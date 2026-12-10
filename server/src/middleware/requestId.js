// Correlation ID for every request: echoed in the X-Request-Id response header, attached to every
// log line, and returned in error bodies so a user-reported failure can be traced in the logs.
import { randomUUID } from 'node:crypto';

export const REQUEST_ID_HEADER = 'X-Request-Id';

// Accept a caller-supplied ID (e.g. from a gateway) only if it is short and plain, so it cannot be
// used for log injection or header abuse.
const SAFE_INCOMING_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function requestId() {
  return function requestIdMiddleware(req, res, next) {
    const incoming = req.get(REQUEST_ID_HEADER);
    req.id = incoming && SAFE_INCOMING_ID.test(incoming) ? incoming : randomUUID();
    res.set(REQUEST_ID_HEADER, req.id);
    next();
  };
}
