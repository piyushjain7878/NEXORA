// Minimal API client for the NEXORA response envelope (docs/api/conventions.md).
//
//   success: { success: true, data, meta? }       → resolves to { data, meta, status }
//   failure: { success: false, error, requestId } → rejects with ApiError
//
// Requests go to the same origin (/api/v1/...): the Vite dev proxy forwards them to the API, so
// cookies stay first-party and no CORS is involved in development.

export const API_BASE = '/api/v1';

export class ApiError extends Error {
  constructor({ status, code, message, details, requestId }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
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
    return { data: body.data, meta: body.meta, status: response.status };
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
  });
}

export function apiGet(path, { signal } = {}) {
  return apiRequest(path, { method: 'GET', signal });
}
