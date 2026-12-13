// Security audit service: the one way the application writes to security_events
// (docs/api/auth.md section 7).
//
// It fills the request context (request ID, keyed IP hash, truncated user agent) and scrubs
// `details`, so a caller cannot put a password, token, cookie, hash or IP into an event by
// accident. Writes are never swallowed: if an event cannot be recorded the operation fails,
// because a security action without its audit record is not acceptable here.
import { keyedHash } from './keys.js';
import { SecurityEvent } from './models/index.js';

export const USER_AGENT_MAX_LENGTH = 200;
const MAX_DETAIL_DEPTH = 4;

// Keys that must never appear in details, at any depth (case-insensitive).
const FORBIDDEN_DETAIL_KEY =
  /pass(word)?|secret|token|cookie|hash|authorization|^ip$|^ips$|ipaddress|^body$|^headers$/i;

/**
 * Copy `details`, dropping forbidden keys and anything that is not plain data.
 * @param {unknown} value
 * @returns {unknown}
 */
export function scrubDetails(value, depth = 0) {
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return value;
  if (value instanceof Date) return value;
  if (depth >= MAX_DETAIL_DEPTH || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    return value.map((item) => scrubDetails(item, depth + 1)).filter((v) => v !== undefined);
  }
  // ObjectId and similar: keep their string form.
  if (typeof value.toHexString === 'function') return value.toHexString();
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_DETAIL_KEY.test(key)) continue;
    const scrubbed = scrubDetails(item, depth + 1);
    if (scrubbed !== undefined) out[key] = scrubbed;
  }
  return out;
}

export function truncateUserAgent(userAgent) {
  if (typeof userAgent !== 'string' || userAgent.length === 0) return null;
  return [...userAgent].slice(0, USER_AGENT_MAX_LENGTH).join('');
}

/**
 * @param {{ clock: import('../../lib/clock.js').Clock, ipHashKey?: Buffer }} deps
 *   ipHashKey may be left out only by request-less callers, such as the admin bootstrap command,
 *   which has no client IP and must not need AUTH_SECRET. Such a service refuses any event that
 *   does carry a client IP, so an IP can never be stored unhashed or silently dropped.
 */
export function createAuditService({ clock, ipHashKey }) {
  if (!clock || typeof clock.now !== 'function') {
    throw new TypeError('createAuditService requires a clock');
  }
  if (ipHashKey !== undefined && !Buffer.isBuffer(ipHashKey)) {
    throw new TypeError('createAuditService: the IP hash key must be a Buffer');
  }

  /** Keyed hash of a client IP, or null when unknown. */
  function hashIp(ip) {
    if (typeof ip !== 'string' || !ip) return null;
    if (!ipHashKey) {
      throw new TypeError('This audit service has no IP hash key and cannot record a client IP');
    }
    return keyedHash(ipHashKey, ip);
  }

  return Object.freeze({
    hashIp,

    /**
     * Record one event.
     * @param {object} event
     * @param {string} event.type one of SECURITY_EVENT_TYPES
     * @param {'success'|'failure'|'blocked'} event.outcome
     * @param {'info'|'warning'|'high'} [event.severity]
     * @param {unknown} [event.userId]
     * @param {string|null} [event.sessionId]
     * @param {import('express').Request} [event.req] supplies request ID, IP and user agent
     * @param {Record<string, unknown>} [event.details]
     * @param {import('mongoose').ClientSession} [event.dbSession] write inside this transaction
     */
    async record({
      type,
      outcome,
      severity = 'info',
      userId = null,
      sessionId = null,
      req,
      details = {},
      dbSession,
    }) {
      const doc = {
        type,
        outcome,
        severity,
        userId: userId ?? null,
        sessionId: sessionId ?? null,
        requestId: typeof req?.id === 'string' ? req.id : null,
        at: new Date(clock.now()),
        ipHash: hashIp(req?.ip),
        userAgent: truncateUserAgent(req?.get?.('user-agent')),
        details: scrubDetails(details) ?? {},
      };
      const [created] = await SecurityEvent.create([doc], dbSession ? { session: dbSession } : {});
      return created;
    },
  });
}
