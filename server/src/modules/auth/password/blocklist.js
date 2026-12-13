// Offline password blocklist (the NCSC top 100,000; see ../data/README.md).
//
// Loaded once, synchronously, the first time it is needed: about 0.8 MB of text, two Sets of
// roughly 100,000 short strings. Never consulted over the network.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEFAULT_BLOCKLIST_PATH = fileURLToPath(
  new URL('../data/ncsc-100k-passwords.txt', import.meta.url),
);

// Leading and trailing characters that are not letters: digits, symbols, spaces.
const EDGE_NON_LETTERS = /^[^\p{L}]+|[^\p{L}]+$/gu;
// Any character repeated two or more times in a row.
const REPEATS = /(.)\1+/gu;

/** Case-folded form used for every comparison. */
export function foldCase(value) {
  return value.normalize('NFKC').toLowerCase();
}

/**
 * The reduced form from contract section 2: leading and trailing digits and symbols stripped,
 * then runs of a repeated character collapsed to one. Input must already be case-folded.
 */
export function reduce(folded) {
  return folded.replace(EDGE_NON_LETTERS, '').replace(REPEATS, '$1');
}

/**
 * @param {string} text the list, one entry per line
 * @returns {{ size: number, isBlocked: (password: string) => boolean }}
 */
export function createBlocklist(text) {
  const exact = new Set();
  const reduced = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const folded = foldCase(line);
    exact.add(folded);
    const r = reduce(folded);
    // An entry made only of digits and symbols reduces to nothing; an empty key would match
    // every password that is itself only digits and symbols, which is not what the rule says.
    if (r) reduced.add(r);
  }

  return Object.freeze({
    size: exact.size,
    /**
     * True when the password is a list entry, or matches one once both are reduced. The
     * comparison is case-insensitive.
     * @param {string} password already NFKC-normalised
     */
    isBlocked(password) {
      const folded = foldCase(password);
      if (exact.has(folded)) return true;
      const stripped = folded.replace(EDGE_NON_LETTERS, '');
      if (stripped && exact.has(stripped)) return true;
      const r = reduce(folded);
      return r.length > 0 && (exact.has(r) || reduced.has(r));
    },
  });
}

let defaultBlocklist;

/** The bundled list, loaded on first use. */
export function getDefaultBlocklist() {
  defaultBlocklist ??= createBlocklist(readFileSync(DEFAULT_BLOCKLIST_PATH, 'utf8'));
  return defaultBlocklist;
}
