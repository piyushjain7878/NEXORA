// Money primitives.
//
// Rules (ADR 0003):
//   * Every amount is an integer number of the currency's minor unit — paise for INR.
//   * Amounts are JavaScript safe integers (|n| <= 2^53 - 1, about ₹90 trillion), so every
//     addition and subtraction of two in-range values is exact; overflow is detected, not hidden.
//   * Floating-point arithmetic is never used on money. Parsing works on the decimal string;
//     formatting uses BigInt division and remainder.
//   * The currency is explicit data. Only INR is supported today; adding a currency means adding
//     an entry to CURRENCIES, not changing call sites.
import { AppError } from './errors.js';

export const CURRENCIES = Object.freeze({
  INR: Object.freeze({ code: 'INR', symbol: '₹', minorUnitDigits: 2 }),
});

export const DEFAULT_CURRENCY = 'INR';
export const SUPPORTED_CURRENCIES = Object.freeze(Object.keys(CURRENCIES));

const MAX_INPUT_LENGTH = 32;
// Integer rupee part: plain digits, Western grouping (1,234,567) or Indian grouping (12,34,567).
const RUPEES = String.raw`(\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})`;
const AMOUNT_PATTERN = new RegExp(String.raw`^${RUPEES}(?:\.(\d{1,2}))?$`);

function invalid(message, name) {
  return AppError.validation(message, [{ path: name, message }]);
}

/** True if `value` is a valid amount in minor units (any sign). */
export function isMinorUnits(value) {
  return Number.isSafeInteger(value);
}

/**
 * Assert that `value` is a valid amount in paise and return it.
 * @param {unknown} value
 * @param {{ name?: string, allowZero?: boolean, allowNegative?: boolean }} [options]
 * @returns {number}
 */
export function assertPaise(
  value,
  { name = 'amount', allowZero = false, allowNegative = false } = {},
) {
  if (!Number.isSafeInteger(value)) {
    throw invalid(`${name} must be a whole number of paise`, name);
  }
  if (value < 0 && !allowNegative) throw invalid(`${name} must not be negative`, name);
  if (value === 0 && !allowZero) throw invalid(`${name} must be greater than zero`, name);
  return value;
}

/**
 * Parse a rupee amount typed by a person ("1,234.50", "12,34,567", "0.5") into paise.
 * Accepts only strings — a JavaScript number may already carry binary rounding error.
 * Rejects: signs, exponents, more than two decimal places, malformed grouping, out-of-range values.
 * @param {unknown} input
 * @param {{ name?: string }} [options]
 * @returns {number} paise (>= 0)
 */
export function parseRupeesToPaise(input, { name = 'amount' } = {}) {
  if (typeof input !== 'string') throw invalid(`${name} must be a decimal string`, name);
  const text = input.trim();
  if (text.length === 0 || text.length > MAX_INPUT_LENGTH) {
    throw invalid(`${name} is not a valid rupee amount`, name);
  }
  const match = AMOUNT_PATTERN.exec(text);
  if (!match) throw invalid(`${name} is not a valid rupee amount`, name);

  const rupees = BigInt(match[1].replaceAll(',', ''));
  const paisePart = BigInt((match[2] ?? '').padEnd(2, '0'));
  const total = rupees * 100n + paisePart;
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw invalid(`${name} is too large`, name);
  return Number(total);
}

function groupIndian(digits) {
  if (digits.length <= 3) return digits;
  const lastThree = digits.slice(-3);
  const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${lastThree}`;
}

/**
 * Format paise for display with Indian digit grouping: 123456789 → "₹12,34,567.89".
 * @param {number} paise
 * @param {{ symbol?: boolean }} [options]
 */
export function formatPaise(paise, { symbol = true } = {}) {
  if (!Number.isSafeInteger(paise)) {
    throw new TypeError('formatPaise expects an integer number of paise');
  }
  const negative = paise < 0;
  const magnitude = BigInt(negative ? -paise : paise);
  const rupees = (magnitude / 100n).toString();
  const fraction = (magnitude % 100n).toString().padStart(2, '0');
  const sign = negative ? '-' : '';
  const prefix = symbol ? CURRENCIES.INR.symbol : '';
  return `${sign}${prefix}${groupIndian(rupees)}.${fraction}`;
}

function checkedResult(result, operation) {
  if (!Number.isSafeInteger(result)) {
    throw new RangeError(`Money ${operation} overflowed the safe integer range`);
  }
  return result;
}

/** Exact sum of two paise amounts; throws on overflow instead of losing precision. */
export function addPaise(a, b) {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) {
    throw new TypeError('addPaise expects integer paise');
  }
  return checkedResult(a + b, 'addition');
}

/** Exact difference of two paise amounts; throws on overflow instead of losing precision. */
export function subtractPaise(a, b) {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) {
    throw new TypeError('subtractPaise expects integer paise');
  }
  return checkedResult(a - b, 'subtraction');
}
