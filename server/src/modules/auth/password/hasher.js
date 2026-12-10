// Argon2id password hashing (OWASP minimum profile: m = 19 MiB, t = 2, p = 1).
//
// Two protections around the raw library:
//   * A concurrency limiter. Each hash takes about 19 MiB and tens of milliseconds of CPU, so an
//     unbounded number of parallel logins could exhaust the server. At most `maxConcurrent` run at
//     once; up to `maxQueue` more wait; beyond that the request fails fast with 503 instead of
//     piling up.
//   * A dummy verification for unknown emails, so "no such account" takes as long as "wrong
//     password" and timing does not reveal which emails are registered.
import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import { AppError } from '../../../lib/errors.js';

export const ARGON2_PARAMS = Object.freeze({
  type: argon2.argon2id,
  memoryCost: 19_456, // KiB = 19 MiB
  timeCost: 2,
  parallelism: 1,
});

/**
 * A small FIFO semaphore.
 * @param {number} maxConcurrent
 * @param {number} maxQueue
 */
export function createLimiter(maxConcurrent, maxQueue) {
  let active = 0;
  const waiting = [];

  function release() {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  }

  return {
    get active() {
      return active;
    },
    get queued() {
      return waiting.length;
    },
    /**
     * Run `task` when a slot is free. Rejects with 503 at once when the queue is full.
     * @template T
     * @param {() => Promise<T>} task
     * @returns {Promise<T>}
     */
    async run(task) {
      if (active < maxConcurrent) {
        active += 1;
      } else if (waiting.length < maxQueue) {
        // The slot is handed over directly by release(), so `active` does not change.
        await new Promise((resolve) => waiting.push(resolve));
      } else {
        throw AppError.serviceUnavailable('The service is busy. Please try again shortly.');
      }
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

/**
 * @param {{ maxConcurrent?: number, maxQueue?: number, params?: object }} [options]
 *   params overrides the Argon2 parameters (tests only; production uses ARGON2_PARAMS)
 */
export function createPasswordHasher({
  maxConcurrent = 4,
  maxQueue = 64,
  params = ARGON2_PARAMS,
} = {}) {
  const limiter = createLimiter(maxConcurrent, maxQueue);
  const options = { ...params, type: argon2.argon2id };
  let dummyHash;

  async function getDummyHash() {
    // A hash of a random value nobody knows, with the same parameters as real hashes.
    dummyHash ??= argon2.hash(randomBytes(32).toString('base64url'), options);
    return dummyHash;
  }

  return Object.freeze({
    limiter,

    /**
     * Compute the dummy hash ahead of the first request. Without this, the first login for an
     * unknown email would take one extra hash and stand out in timing.
     */
    async warmUp() {
      await getDummyHash();
    },

    /**
     * @param {string} password already normalised (NFKC) and policy-checked
     * @returns {Promise<string>} PHC string starting "$argon2id$"
     */
    hash(password) {
      return limiter.run(() => argon2.hash(password, options));
    },

    /**
     * Constant-shape verification. Never throws for a wrong or malformed hash; returns false.
     * @param {string} hash
     * @param {string} password already normalised (NFKC)
     */
    async verify(hash, password) {
      return limiter.run(async () => {
        try {
          return await argon2.verify(hash, password);
        } catch {
          return false;
        }
      });
    },

    /**
     * Spend the same work as verify() for an email that has no account. Always false.
     * @param {string} password
     */
    async verifyDummy(password) {
      const hash = await getDummyHash();
      await limiter.run(async () => {
        try {
          await argon2.verify(hash, password);
        } catch {
          // Ignore: the result is false either way.
        }
      });
      return false;
    },

    /** True when a stored hash uses weaker parameters than the current ones. */
    needsRehash(hash) {
      try {
        return argon2.needsRehash(hash, options);
      } catch {
        return true;
      }
    },
  });
}
