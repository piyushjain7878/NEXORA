// Email identifiers (docs/api/auth.md section 2).

/**
 * Canonical form for lookup and throttling: NFKC, trimmed, lowercased. So `Alice@Example.com`
 * and the full-width `ａｌｉｃｅ@example.com` are one identifier.
 * @param {string} email
 */
export function normalizeEmail(email) {
  return email.normalize('NFKC').trim().toLowerCase();
}

/** The part before the last `@` of an already-normalised email. */
export function localPart(normalizedEmail) {
  const at = normalizedEmail.lastIndexOf('@');
  return at === -1 ? normalizedEmail : normalizedEmail.slice(0, at);
}
