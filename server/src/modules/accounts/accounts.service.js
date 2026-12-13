// Customer accounts: open, list, read, statement. Every read is scoped to the caller: another
// customer's account answers 404, exactly like one that does not exist.
import { inList, toObjectId } from '../../db/query.js';
import { withTransaction } from '../../db/transaction.js';
import { AppError } from '../../lib/errors.js';
import { DEFAULT_CURRENCY } from '../../lib/money.js';
import { pageMeta } from '../../lib/response.js';
import { User } from '../auth/models/index.js';
import { Journal, LedgerEntry } from '../ledger/ledger.models.js';
import {
  ensureSystemAccount,
  newAccountNumber,
  postJournal,
  SYSTEM_ACCOUNTS,
} from '../ledger/ledger.service.js';
import { Account } from './account.model.js';
import { counterpartyView, ownAccountView } from './banking.views.js';

export const MAX_ACCOUNTS_PER_CUSTOMER = 3;
export const OPENING_CREDIT_DESCRIPTION = 'Simulated opening credit (educational demo funds)';

/** The caller's own customer account, or 404. */
export async function findOwnAccount(userId, accountId, dbSession) {
  const query = Account.findOne({
    _id: toObjectId(accountId),
    ownerUserId: userId,
    kind: 'customer',
  });
  const account = await (dbSession ? query.session(dbSession) : query).lean();
  if (!account) throw AppError.notFound('Account not found');
  return account;
}

/**
 * @param {{ clock: { now(): number }, openingCreditPaise: number }} deps
 */
export function createAccountsService({ clock, openingCreditPaise }) {
  async function openAccount(user, { type }) {
    const funding =
      openingCreditPaise > 0 ? await ensureSystemAccount(SYSTEM_ACCOUNTS.FUNDING, clock) : null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const account = await withTransaction(async (dbSession) => {
          const existing = await Account.countDocuments({
            ownerUserId: user._id,
            kind: 'customer',
          }).session(dbSession);
          if (existing >= MAX_ACCOUNTS_PER_CUSTOMER) {
            throw AppError.unprocessable(
              `A customer can open at most ${MAX_ACCOUNTS_PER_CUSTOMER} accounts`,
            );
          }
          const now = new Date(clock.now());
          const [created] = await Account.create(
            [
              {
                accountNumber: newAccountNumber(),
                kind: 'customer',
                ownerUserId: user._id,
                ownerSlot: existing + 1,
                type,
                status: 'active',
                currency: DEFAULT_CURRENCY,
                balancePaise: 0,
                holdPaise: 0,
                version: 0,
                createdAt: now,
                updatedAt: now,
              },
            ],
            { session: dbSession },
          );
          if (existing === 0 && funding) {
            await postJournal(dbSession, {
              clock,
              type: 'opening_credit',
              fromAccountId: funding._id,
              toAccountId: created._id,
              amountPaise: openingCreditPaise,
              description: OPENING_CREDIT_DESCRIPTION,
            });
          }
          return Account.findById(created._id).session(dbSession).lean();
        });
        return ownAccountView(account);
      } catch (err) {
        // A concurrent open took the same slot, or (astronomically rarely) the same account
        // number: nothing was committed, try again with fresh values.
        if (err?.code !== 11000) throw err;
      }
    }
    throw AppError.conflict('Could not open the account. Please try again.');
  }

  async function listAccounts(user) {
    const accounts = await Account.find({ ownerUserId: user._id, kind: 'customer' })
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    return accounts.map(ownAccountView);
  }

  async function getAccount(user, accountId) {
    return ownAccountView(await findOwnAccount(user._id, accountId));
  }

  /** Statement: the account's ledger entries, newest first. */
  async function history(user, accountId, { page, pageSize }) {
    const account = await findOwnAccount(user._id, accountId);
    const filter = { accountId: account._id };
    const [entries, totalItems] = await Promise.all([
      LedgerEntry.find(filter)
        .sort({ postedAt: -1, _id: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      LedgerEntry.countDocuments(filter),
    ]);

    if (entries.length === 0) {
      return { items: [], meta: pageMeta(page, pageSize, totalItems) };
    }

    const [journals, counterparties] = await Promise.all([
      Journal.find({ _id: inList(entries.map((e) => e.journalId)) }).lean(),
      Account.find({ _id: inList(entries.map((e) => e.counterpartyAccountId)) }).lean(),
    ]);
    const ownerIds = counterparties.map((a) => a.ownerUserId).filter(Boolean);
    const owners =
      ownerIds.length > 0
        ? await User.find({ _id: inList(ownerIds) })
            .select('fullName')
            .lean()
        : [];
    const journalById = new Map(journals.map((j) => [String(j._id), j]));
    const accountById = new Map(counterparties.map((a) => [String(a._id), a]));
    const ownerById = new Map(owners.map((u) => [String(u._id), u]));

    const items = entries.map((entry) => {
      const journal = journalById.get(String(entry.journalId));
      const other = accountById.get(String(entry.counterpartyAccountId)) ?? null;
      return {
        id: String(entry._id),
        transactionId: String(entry.journalId),
        reference: journal?.reference ?? null,
        type: journal?.type ?? null,
        direction: entry.side,
        amountPaise: entry.amountPaise,
        currency: entry.currency,
        balanceAfterPaise: entry.balanceAfterPaise,
        description: journal?.description ?? '',
        counterparty: counterpartyView(
          other,
          other?.ownerUserId ? ownerById.get(String(other.ownerUserId)) : null,
          user._id,
        ),
        postedAt: new Date(entry.postedAt).toISOString(),
      };
    });
    return { items, meta: pageMeta(page, pageSize, totalItems) };
  }

  return Object.freeze({ openAccount, listAccounts, getAccount, history });
}
