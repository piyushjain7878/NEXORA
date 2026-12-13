import { AppError, ERROR_CODES, isAppError } from '../../src/lib/errors.js';
import { created, errorBody, noContent, ok, pageMeta } from '../../src/lib/response.js';

function fakeResponse() {
  return {
    statusCode: undefined,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

describe('AppError', () => {
  it('carries a code, the matching HTTP status and optional details', () => {
    const err = AppError.validation('Bad input', [{ path: 'amount', message: 'required' }]);
    expect(err).toBeInstanceOf(Error);
    expect(isAppError(err)).toBe(true);
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.status).toBe(400);
    expect(err.details).toEqual([{ path: 'amount', message: 'required' }]);
  });

  it.each([
    ['notFound', 'NOT_FOUND', 404],
    ['conflict', 'CONFLICT', 409],
    ['forbidden', 'FORBIDDEN', 403],
    ['unauthenticated', 'UNAUTHENTICATED', 401],
    ['unprocessable', 'UNPROCESSABLE', 422],
    ['serviceUnavailable', 'SERVICE_UNAVAILABLE', 503],
    ['invalidCredentials', 'INVALID_CREDENTIALS', 401],
    ['sessionLocked', 'SESSION_LOCKED', 401],
    ['stepUpRequired', 'STEP_UP_REQUIRED', 403],
    ['refreshConflict', 'REFRESH_CONFLICT', 409],
  ])('AppError.%s() maps to %s / %i', (factory, code, status) => {
    const err = AppError[factory]();
    expect(err.code).toBe(code);
    expect(err.status).toBe(status);
    expect(err.message.length).toBeGreaterThan(0);
  });

  it('refuses unknown error codes', () => {
    expect(() => new AppError('TEAPOT', 'no')).toThrow(TypeError);
  });

  it('keeps the original cause for logging', () => {
    const cause = new Error('low-level');
    expect(new AppError('CONFLICT', 'dup', { cause }).cause).toBe(cause);
  });

  it('rateLimited() carries a whole-second Retry-After, rounded up, at least 1', () => {
    const err = AppError.rateLimited(14.2);
    expect(err.code).toBe('RATE_LIMITED');
    expect(err.status).toBe(429);
    expect(err.retryAfterSeconds).toBe(15);
    expect(AppError.rateLimited(0).retryAfterSeconds).toBe(1);
    expect(AppError.rateLimited(60).retryAfterSeconds).toBe(60);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses an invalid retryAfterSeconds (%p)',
    (value) => {
      expect(() => AppError.rateLimited(value)).toThrow(TypeError);
    },
  );

  it('has no Retry-After unless one is given', () => {
    expect(AppError.unauthenticated().retryAfterSeconds).toBeUndefined();
  });

  it('maps every code to an HTTP error status', () => {
    for (const status of Object.values(ERROR_CODES)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(600);
    }
  });
});

describe('response envelope', () => {
  it('ok() sends success + data, and meta only when given', () => {
    const res = fakeResponse();
    ok(res, { id: 1 });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true, data: { id: 1 } });

    const res2 = fakeResponse();
    ok(res2, [], { meta: { page: 1 } });
    expect(res2.body).toEqual({ success: true, data: [], meta: { page: 1 } });
  });

  it('created() uses 201', () => {
    const res = fakeResponse();
    created(res, { id: 2 });
    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
  });

  it('errorBody() builds the error envelope, details only when given', () => {
    expect(errorBody({ code: 'NOT_FOUND', message: 'gone', requestId: 'r1' })).toEqual({
      success: false,
      error: { code: 'NOT_FOUND', message: 'gone' },
      requestId: 'r1',
    });
    expect(
      errorBody({ code: 'VALIDATION_ERROR', message: 'bad', details: [1], requestId: 'r2' }).error
        .details,
    ).toEqual([1]);
  });

  it('noContent() sends 204 and ends the response', () => {
    const res = fakeResponse();
    noContent(res);
    expect(res.statusCode).toBe(204);
    expect(res.ended).toBe(true);
  });

  it('pageMeta() computes totalPages accurately', () => {
    expect(pageMeta(1, 20, 0)).toEqual({ page: 1, pageSize: 20, totalItems: 0, totalPages: 0 });
    expect(pageMeta(2, 15, 31)).toEqual({ page: 2, pageSize: 15, totalItems: 31, totalPages: 3 });
  });
});
