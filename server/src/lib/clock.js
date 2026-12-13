// Injectable clock.
//
// Every expiry, delay, decay and lock rule reads time through a clock object instead of calling
// Date.now() directly, so tests (and the independent QA harness) can move time without sleeping.
// Database-side timestamps are never used for these rules for the same reason.

/** @typedef {{ now: () => number }} Clock  now() returns epoch milliseconds */

/** The real clock, used in production. */
export const systemClock = Object.freeze({ now: () => Date.now() });

/**
 * Check that a value is a usable clock and return it.
 * @param {unknown} clock
 * @returns {Clock}
 */
export function assertClock(clock) {
  if (!clock || typeof clock.now !== 'function') {
    throw new TypeError('clock must be an object with a now() method returning epoch milliseconds');
  }
  return /** @type {Clock} */ (clock);
}

/**
 * Current time as a Date, from the given clock.
 * @param {Clock} clock
 */
export function nowDate(clock) {
  return new Date(clock.now());
}
