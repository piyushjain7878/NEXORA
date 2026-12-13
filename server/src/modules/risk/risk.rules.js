// Rule-based transfer risk assessment (educational, deliberately simple and explainable).
//
// Each rule that matches adds a reason code and a weight. The score decides the level. A flag is
// INFORMATION for staff review: it never blocks or delays the transfer, and customers never see
// it. All arithmetic is on integer paise (ADR 0003); no floating point.
//
//   HIGH_VALUE       amount ≥ ₹50,000
//   NEW_PAYEE        paid to a beneficiary saved less than 24 hours earlier
//   DRAINS_BALANCE   amount ≥ 90% of the source balance before the transfer (amounts ≥ ₹1,000)
//   RAPID_TRANSFERS  3 or more transfers out of the same account within 10 minutes (this one
//                    included)

export const RISK_RULES = Object.freeze({
  HIGH_VALUE: Object.freeze({ weight: 40, thresholdPaise: 5_000_000 }),
  NEW_PAYEE: Object.freeze({ weight: 25, windowMs: 24 * 60 * 60_000 }),
  DRAINS_BALANCE: Object.freeze({ weight: 20, numerator: 9, denominator: 10, minPaise: 100_000 }),
  RAPID_TRANSFERS: Object.freeze({ weight: 30, count: 3, windowMs: 10 * 60_000 }),
});

export const RISK_LEVELS = Object.freeze(['low', 'medium', 'high']);

export function levelForScore(score) {
  if (score >= 60) return 'high';
  if (score >= 30) return 'medium';
  return 'low';
}

/**
 * @param {object} input
 * @param {number} input.amountPaise
 * @param {number} input.balanceBeforePaise source balance immediately before the debit
 * @param {Date | null} input.beneficiaryCreatedAt null when paying an own account
 * @param {number} input.recentTransferCount transfers out of the source account inside the
 *   RAPID_TRANSFERS window, including this one
 * @param {number} input.now epoch ms
 * @returns {{ score: number, level: string, reasons: { code: string, message: string }[] }}
 */
export function assessTransfer({
  amountPaise,
  balanceBeforePaise,
  beneficiaryCreatedAt,
  recentTransferCount,
  now,
}) {
  const reasons = [];
  let score = 0;
  const add = (code, message) => {
    reasons.push({ code, message });
    score += RISK_RULES[code].weight;
  };

  if (amountPaise >= RISK_RULES.HIGH_VALUE.thresholdPaise) {
    add('HIGH_VALUE', 'Amount is ₹50,000 or more');
  }
  if (
    beneficiaryCreatedAt &&
    now - new Date(beneficiaryCreatedAt).getTime() < RISK_RULES.NEW_PAYEE.windowMs
  ) {
    add('NEW_PAYEE', 'Payee was added less than 24 hours before the transfer');
  }
  const drain = RISK_RULES.DRAINS_BALANCE;
  if (
    amountPaise >= drain.minPaise &&
    BigInt(amountPaise) * BigInt(drain.denominator) >=
      BigInt(balanceBeforePaise) * BigInt(drain.numerator)
  ) {
    add('DRAINS_BALANCE', 'Transfer uses 90% or more of the available balance');
  }
  if (recentTransferCount >= RISK_RULES.RAPID_TRANSFERS.count) {
    add('RAPID_TRANSFERS', `${recentTransferCount} transfers from this account within 10 minutes`);
  }
  return { score, level: levelForScore(score), reasons };
}
