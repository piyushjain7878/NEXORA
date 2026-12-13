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
  INVALID_CREDENTIALS: 401,
  SESSION_LOCKED: 401,
  FORBIDDEN: 403,
  STEP_UP_REQUIRED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  REFRESH_CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  UNPROCESSABLE: 422,
  INSUFFICIENT_FUNDS: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
});

export class AppError extends Error {
  /**
   * @param {keyof typeof ERROR_CODES} code
   * @param {string} message  client-safe message
   * @param {{ details?: unknown, cause?: unknown, retryAfterSeconds?: number }} [options]
   *   retryAfterSeconds becomes the Retry-After response header (whole seconds, at least 1)
   */
  constructor(code, message, { details, cause, retryAfterSeconds } = {}) {
    if (!Object.hasOwn(ERROR_CODES, code)) {
      throw new TypeError(`Unknown error code: ${code}`);
    }
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_CODES[code];
    if (details !== undefined) this.details = details;
    if (retryAfterSeconds !== undefined) {
      if (!Number.isFinite(retryAfterSeconds) || retryAfterSeconds < 0) {
        throw new TypeError('retryAfterSeconds must be a non-negative number');
      }
      // Round up so a client that waits exactly this long is never early.
      this.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
    }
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

  // Authentication. Messages are deliberately generic: they never say whether the email exists,
  // which factor was wrong, or why a session ended.

  // The default is the exact contract text (docs/api/auth.md section 4.2); QA asserts it verbatim.
  static invalidCredentials(message = 'Email or password is incorrect.') {
    return new AppError('INVALID_CREDENTIALS', message);
  }

  static sessionLocked(message = 'Session is locked. Enter your password to continue.') {
    return new AppError('SESSION_LOCKED', message);
  }

  static stepUpRequired(message = 'Please confirm your password to continue') {
    return new AppError('STEP_UP_REQUIRED', message);
  }

  static refreshConflict(message = 'Session is being refreshed by another request. Retry once.') {
    return new AppError('REFRESH_CONFLICT', message);
  }

  // Money movement.

  static insufficientFunds(message = 'Insufficient available balance for this transfer') {
    return new AppError('INSUFFICIENT_FUNDS', message);
  }

  /** @param {number} retryAfterSeconds */
  static rateLimited(retryAfterSeconds, message = 'Too many attempts. Please try again later.') {
    return new AppError('RATE_LIMITED', message, { retryAfterSeconds });
  }
}

export function isAppError(err) {
  return err instanceof AppError;
}
