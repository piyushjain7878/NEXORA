// Money on the client (ADR 0003). The API speaks integer paise only.
//
//   parseRupeesToPaise("1,234.50") → { ok: true, paise: 123450 }
//   formatPaise(123450)            → "₹1,234.50"
//
// Typed text is converted with string and BigInt arithmetic only. Never parseFloat(x) * 100:
// 1.15 * 100 === 114.99999999999999 in JavaScript.

const RUPEES = String.raw`(\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})`;
const AMOUNT = new RegExp(String.raw`^${RUPEES}(?:\.(\d*))?$`);
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * @param {string} input what the person typed, in rupees
 * @param {{ maxPaise?: number }} [options]
 * @returns {{ ok: true, paise: number } | { ok: false, error: string }}
 */
export function parseRupeesToPaise(input, { maxPaise } = {}) {
  if (typeof input !== 'string') return { ok: false, error: 'Enter an amount' };
  const text = input.trim().replace(/^₹\s*/, '');
  if (text === '') return { ok: false, error: 'Enter an amount' };
  if (text.length > 24) return { ok: false, error: 'Amount is too long' };
  if (/^[-+]/.test(text)) return { ok: false, error: 'Enter a positive amount' };
  const match = AMOUNT.exec(text);
  if (!match) return { ok: false, error: 'Enter a valid amount, for example 1,250.50' };
  const fraction = match[2] ?? '';
  if (fraction.length > 2) {
    return { ok: false, error: 'Use at most two decimal places (paise)' };
  }
  const paise = BigInt(match[1].replaceAll(',', '')) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (paise === 0n) return { ok: false, error: 'Amount must be greater than zero' };
  if (paise > MAX_SAFE) return { ok: false, error: 'Amount is too large' };
  const value = Number(paise);
  if (maxPaise !== undefined && value > maxPaise) {
    return { ok: false, error: `The maximum is ${formatPaise(maxPaise)}` };
  }
  return { ok: true, paise: value };
}

function groupIndian(digits) {
  if (digits.length <= 3) return digits;
  const lastThree = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${lastThree}`;
}

/** "₹12,34,567.89" with Indian digit grouping; BigInt division, no floating point. */
export function formatPaise(paise, { symbol = true, signed = false } = {}) {
  if (!Number.isSafeInteger(paise)) return '—';
  const negative = paise < 0;
  const magnitude = BigInt(negative ? -paise : paise);
  const rupees = groupIndian((magnitude / 100n).toString());
  const fraction = (magnitude % 100n).toString().padStart(2, '0');
  const sign = negative ? '−' : signed && paise > 0 ? '+' : '';
  return `${sign}${symbol ? '₹' : ''}${rupees}.${fraction}`;
}

/** Exact sum of integer paise amounts (null if any value is not a safe integer). */
export function sumPaise(values) {
  let total = 0n;
  for (const v of values) {
    if (!Number.isSafeInteger(v)) return null;
    total += BigInt(v);
  }
  return total > MAX_SAFE || total < -MAX_SAFE ? null : Number(total);
}
