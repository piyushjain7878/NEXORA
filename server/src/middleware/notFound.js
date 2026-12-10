import { AppError } from '../lib/errors.js';

/** Any request that reaches this point matched no route. */
export function notFound() {
  return function notFoundMiddleware(_req, _res, next) {
    next(AppError.notFound('Route not found'));
  };
}
