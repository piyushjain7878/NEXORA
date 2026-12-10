// Removes connection strings, credentials and Atlas hostnames from free text before it can reach
// a log line, the console or an HTTP response.
//
// Why this exists: MongoDB driver errors (server selection timeouts, DNS failures, parse errors)
// can embed the connection string or the cluster host in their message. Structured-log redaction
// only covers known object keys, so free-text messages need their own pass.

const MONGO_URI = /mongodb(?:\+srv)?:\/\/[^\s"'<>`]+/gi;
// user:password@ appearing anywhere (e.g. in another URL scheme).
const USERINFO = /[^\s:@/"'`]+:[^\s@/"'`]+@/g;
// Atlas cluster hostnames, with or without a port.
const ATLAS_HOST = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.mongodb\.net(?::\d+)?\b/gi;

export const REDACTED = '[REDACTED]';

/**
 * @param {unknown} text
 * @returns {unknown} the same value, with secrets replaced if it was a string
 */
export function redactSecrets(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(MONGO_URI, `mongodb://${REDACTED}`)
    .replace(USERINFO, `${REDACTED}@`)
    .replace(ATLAS_HOST, `${REDACTED}-host`);
}

/**
 * Produce a safe, single-line description of an error for operator-facing output
 * (scripts, startup failures). Never includes the stack.
 * @param {unknown} err
 */
export function describeErrorSafely(err) {
  if (err instanceof Error) {
    const name = err.name && err.name !== 'Error' ? `${err.name}: ` : '';
    return redactSecrets(`${name}${err.message}`);
  }
  return redactSecrets(String(err));
}
