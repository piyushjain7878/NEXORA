// Response shapes for banking data. Other customers are shown only by masked account number and
// a shortened name; internal account IDs of other customers are never returned to a customer.
import { availableBalance, maskAccountNumber } from './account.model.js';

export const SYSTEM_DISPLAY_NAME = 'NEXORA (simulation)';

/** "Priya Sharma" → "Priya S."; one word stays as it is. */
export function shortName(fullName) {
  const parts = String(fullName ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'Customer';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts.at(-1)[0]}.`;
}

export function ownAccountView(account) {
  return {
    id: String(account._id),
    accountNumber: account.accountNumber,
    type: account.type,
    status: account.status,
    currency: account.currency,
    balancePaise: account.balancePaise,
    availableBalancePaise: availableBalance(account),
    createdAt: new Date(account.createdAt).toISOString(),
  };
}

/**
 * How a customer sees the other side of a movement.
 * @param {object | null} account the counterparty account
 * @param {object | null} owner its owner (User)
 * @param {unknown} viewerUserId
 */
export function counterpartyView(account, owner, viewerUserId) {
  if (!account) return { name: 'Unknown', accountNumberMasked: null, own: false };
  if (account.kind === 'system') {
    return { name: SYSTEM_DISPLAY_NAME, accountNumberMasked: null, own: false };
  }
  const own = String(account.ownerUserId) === String(viewerUserId);
  return {
    name: own ? 'Own account' : shortName(owner?.fullName),
    accountNumberMasked: maskAccountNumber(account.accountNumber),
    own,
  };
}

export function beneficiaryView(beneficiary, account, owner) {
  return {
    id: String(beneficiary._id),
    nickname: beneficiary.nickname,
    accountNumberMasked: maskAccountNumber(account?.accountNumber ?? '????'),
    payeeName: shortName(owner?.fullName),
    accountStatus: account?.status === 'active' ? 'active' : 'unavailable',
    createdAt: new Date(beneficiary.createdAt).toISOString(),
  };
}

export const pageMeta = (page, pageSize, totalItems) => ({
  page,
  pageSize,
  totalItems,
  totalPages: Math.ceil(totalItems / pageSize),
});
