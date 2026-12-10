// Application error model.
//
// An AppError is an *expected* failure whose code and message are safe to show to the client
// (bad input, missing resource, conflict…). Anything that is not an AppError is treated as an
// unexpected fault: it is logged in full and the client only ever sees a generic 500.

/** Stable, machine-readable error codes and their HTTP status. Part of the API contract. */
export const ERROR_CODES = Object.freeze({
  VALIDATION_ERROR: 400,
  INVALID_JSON: 400,
  BAD_REQUEST: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  UNPROCESSABLE: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
});

export class AppError extends Error {
  /**
   * @param {keyof typeof ERROR_CODES} code
   * @param {string} message  client-safe message
   * @param {{ details?: unknown, cause?: unknown }} [options]
   */
  constructor(code, message, { details, cause } = {}) {
    if (!Object.hasOwn(ERROR_CODES, code)) {
      throw new TypeError(`Unknown error code: ${code}`);
    }
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_CODES[code];
    if (details !== undefined) this.details = details;
  }

  static validation(message = 'Request validation failed', details) {
    return new AppError('VALIDATION_ERROR', message, { details });
  }

  static badRequest(message = 'Bad request', details) {
    return new AppError('BAD_REQUEST', message, { details });
  }

  static unauthenticated(message = 'Authentication required') {
    return new AppError('UNAUTHENTICATED', message);
  }

  static forbidden(message = 'You do not have permission to perform this action') {
    return new AppError('FORBIDDEN', message);
  }

  static notFound(message = 'Resource not found') {
    return new AppError('NOT_FOUND', message);
  }

  static conflict(message = 'Conflict', details) {
    return new AppError('CONFLICT', message, { details });
  }

  static unprocessable(message = 'Unprocessable request', details) {
    return new AppError('UNPROCESSABLE', message, { details });
  }

  static serviceUnavailable(message = 'Service temporarily unavailable') {
    return new AppError('SERVICE_UNAVAILABLE', message);
  }
}

export function isAppError(err) {
  return err instanceof AppError;
}
