// Display helpers for dates and identifiers.

const DATE_TIME = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const DATE = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

export const formatDateTime = (iso) => (iso ? DATE_TIME.format(new Date(iso)) : '—');
export const formatDate = (iso) => (iso ? DATE.format(new Date(iso)) : '—');

/** "1234 5678 9012" for a full 12-digit account number shown to its owner. */
export const groupAccountNumber = (n) => (n ? String(n).replace(/(\d{4})(?=\d)/g, '$1 ') : '—');

export const TRANSACTION_TYPE_LABELS = Object.freeze({
  opening_credit: 'Opening credit',
  deposit: 'Deposit',
  transfer: 'Transfer',
  reversal: 'Reversal',
});

export const typeLabel = (type) => TRANSACTION_TYPE_LABELS[type] ?? type ?? '—';

/** Parse a 1-based positive integer page query parameter, falling back to 1. */
export function parsePageParam(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/** Unicode-safe uppercase first character for avatar badges. */
export function firstInitial(text, fallback = '?') {
  const first = [...String(text ?? '').trim()][0];
  return first ? first.toUpperCase() : fallback;
}

/** A fresh Idempotency-Key for one attempt of a money-moving operation. */
export function newIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
