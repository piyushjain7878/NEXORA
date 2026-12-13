// Custom HTTP headers that are part of the API contract (docs/api/auth.md section 3).

/**
 * Sent by the NEXORA web client on every cookie-authenticated request. A cross-site form or
 * simple request cannot set a custom header, and a cross-origin script cannot send one without a
 * CORS preflight, which only the allow-listed origins pass.
 */
export const CLIENT_HEADER = 'X-Nexora-Client';

/** The only accepted value of CLIENT_HEADER. */
export const CLIENT_HEADER_VALUE = 'web';
