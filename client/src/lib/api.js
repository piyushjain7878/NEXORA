// Minimal API client for the NEXORA response envelope (docs/api/conventions.md).
//
//   success: { success: true, data, meta? }       → resolves to { data, meta, status }
//   failure: { success: false, error, requestId } → rejects with ApiError
//
// Requests go to the same origin (/api/v1/...): the Vite dev proxy forwards them to the API, so
// cookies stay first-party and no CORS is involved in development.

export const API_BASE = '/api/v1';

export class ApiError extends Error {
  constructor({ status, code, message, details, requestId, retryAfterSeconds }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.retryAfterSeconds = retryAfterSeconds;
  }

  /** The message for a form field, from the API's validation details (`body.<field>`). */
  fieldMessage(field) {
    if (!Array.isArray(this.details)) return undefined;
    return this.details.find((d) => d.path === `body.${field}`)?.message;
  }

  /** Return a copy of this ApiError with an updated user-facing message. */
  withMessage(message) {
    return new ApiError({
      status: this.status,
      code: this.code,
      message,
      details: this.details,
      requestId: this.requestId,
      retryAfterSeconds: this.retryAfterSeconds,
    });
  }
}

async function parseBody(response) {
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/json')) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * @param {string} path  path under /api/v1, e.g. '/health'
 * @param {RequestInit} [init]
 */
export async function apiRequest(path, init = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      ...init,
      headers: { Accept: 'application/json', ...init.headers },
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Could not reach the NEXORA API.',
    });
  }

  const body = await parseBody(response);
  if (body?.success === true) {
    return {
      data: body.data,
      meta: body.meta,
      status: response.status,
      replayed: response.headers.get('idempotent-replayed') === 'true',
    };
  }
  if (response.ok && body === null) {
    return { data: null, meta: undefined, status: response.status, replayed: false }; // 204
  }

  // A JSON error envelope from the API, or something else entirely (e.g. the dev proxy answering
  // 502/504 because the API is not running).
  const error = body?.error;
  throw new ApiError({
    status: response.status,
    code: error?.code ?? 'UNEXPECTED_RESPONSE',
    message: error?.message ?? 'The API returned an unexpected response.',
    details: error?.details,
    requestId: body?.requestId,
    retryAfterSeconds: Number(response.headers.get('retry-after')) || undefined,
  });
}

/** Request options for a JSON body. */
export function jsonBody(method, body, headers = {}) {
  return {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
  };
}

export function apiGet(path, { signal } = {}) {
  return apiRequest(path, { method: 'GET', signal });
}
