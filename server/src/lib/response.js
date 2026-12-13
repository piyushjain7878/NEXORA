// The single response envelope used by every endpoint (see docs/api/conventions.md).
//
//   success: { "success": true,  "data": <payload>, "meta"?: { ... } }
//   failure: { "success": false, "error": { "code", "message", "details"? }, "requestId" }

/**
 * @param {import('express').Response} res
 * @param {unknown} data
 * @param {{ status?: number, meta?: Record<string, unknown> }} [options]
 */
export function ok(res, data, { status = 200, meta } = {}) {
  const body = { success: true, data };
  if (meta !== undefined) body.meta = meta;
  return res.status(status).json(body);
}

/** 201 Created with the same envelope. */
export function created(res, data, { meta } = {}) {
  return ok(res, data, { status: 201, meta });
}

/** 204 No Content. */
export function noContent(res) {
  return res.status(204).end();
}

/** Standard pagination `meta` block (docs/api/conventions.md). */
export function pageMeta(page, pageSize, totalItems) {
  return {
    page,
    pageSize,
    totalItems,
    totalPages: Math.ceil(totalItems / pageSize),
  };
}

/**
 * Build (but do not send) an error body. Used by the central error handler.
 * @param {{ code: string, message: string, details?: unknown, requestId?: string }} params
 */
export function errorBody({ code, message, details, requestId }) {
  const error = { code, message };
  if (details !== undefined) error.details = details;
  return { success: false, error, requestId };
}
