// Internal transfers between customer accounts.
//
// One transfer = one idempotent request = one MongoDB transaction that:
//   * re-reads the source account (must be the caller's) and the destination (one of the caller's
//     own accounts, or the account behind one of the caller's beneficiaries);
//   * posts a balanced two-line journal through the ledger (atomic no-overdraft debit + credit);
//   * assesses risk (risk flag, never blocking) and notifies both customers;
//   * marks the idempotency key completed with the response.
// Any refusal rolls the whole transaction back: no partial transfer can exist.
import mongoose from 'mongoose';
import { AppError } from '../../lib/errors.js';
import { findOwnAccount } from '../accounts/accounts.service.js';
import { Account } from '../accounts/account.model.js';
import { counterpartyView, shortName } from '../accounts/banking.views.js';
import { User } from '../auth/models/index.js';
import { Beneficiary } from '../beneficiaries/beneficiary.model.js';
import { requestFingerprint, runIdempotent } from '../idempotency/idempotency.js';
import { postJournal } from '../ledger/ledger.service.js';
import { notifyAccountOwners } from '../notifications/notifications.service.js';
import { assessAndFlagTransfer } from '../risk/risk.service.js';

const oid = (id) => new mongoose.Types.ObjectId(String(id));

export function createTransfersService({ clock }) {
  /** @returns {Promise<{ destination: object, beneficiary: object | null }>} */
  async function resolveDestination(user, body, dbSession) {
    if (body.toAccountId) {
      return {
        destination: await findOwnAccount(user._id, body.toAccountId, dbSession),
        beneficiary: null,
      };
    }
    const beneficiary = await Beneficiary.findOne({
      _id: oid(body.beneficiaryId),
      ownerUserId: user._id,
    })
      .session(dbSession)
      .lean();
    if (!beneficiary) throw AppError.notFound('Beneficiary not found');
    const account = await Account.findOne({ _id: beneficiary.accountId, kind: 'customer' })
      .session(dbSession)
      .lean();
    if (!account) throw AppError.unprocessable('The payee account cannot receive transfers');
    return { destination: account, beneficiary };
  }

  /**
   * @param {{ user: object }} auth
   * @param {object} body validated transferSchema
   * @param {string} key Idempotency-Key
   */
  async function createTransfer({ user }, body, key) {
    return runIdempotent({
      clock,
      userId: user._id,
      key,
      fingerprint: requestFingerprint('transfer:create', body),
      execute: async (dbSession) => {
        const source = await findOwnAccount(user._id, body.fromAccountId, dbSession);
        const { destination, beneficiary } = await resolveDestination(user, body, dbSession);
        if (String(source._id) === String(destination._id)) {
          throw AppError.unprocessable('Cannot transfer to the same account');
        }
        if (source.status !== 'active') {
          throw AppError.unprocessable('The source account is not active');
        }
        if (destination.status !== 'active') {
          throw AppError.unprocessable('The payee account cannot receive transfers');
        }

        const { journal, entries } = await postJournal(dbSession, {
          clock,
          type: 'transfer',
          fromAccountId: source._id,
          toAccountId: destination._id,
          amountPaise: body.amountPaise,
          description: body.note ?? '',
          initiatedByUserId: user._id,
        });
        const debit = entries.find((e) => e.side === 'debit');
        const payeeOwner = await User.findById(destination.ownerUserId)
          .select('fullName')
          .session(dbSession)
          .lean();

        // Same transaction as the money: exactly one flag and one set of notifications per
        // transfer, and none if it rolls back. Risk rules only flag; they never refuse.
        await assessAndFlagTransfer(dbSession, {
          clock,
          journal,
          source,
          balanceAfterPaise: debit.balanceAfterPaise,
          beneficiary,
          userId: user._id,
        });
        const ownTransfer = String(destination.ownerUserId) === String(user._id);
        await notifyAccountOwners(
          dbSession,
          { clock },
          ownTransfer
            ? [{ account: source, type: 'own_transfer', journal }]
            : [
                {
                  account: source,
                  type: 'transfer_sent',
                  journal,
                  counterpartyName: shortName(payeeOwner?.fullName),
                },
                {
                  account: destination,
                  type: 'transfer_received',
                  journal,
                  counterpartyName: shortName(user.fullName),
                },
              ],
        );

        return {
          status: 201,
          body: {
            id: String(journal._id),
            reference: journal.reference,
            status: 'completed',
            type: 'transfer',
            amountPaise: journal.amountPaise,
            currency: journal.currency,
            note: journal.description,
            fromAccount: { id: String(source._id), accountNumber: source.accountNumber },
            toAccount: counterpartyView(destination, payeeOwner, user._id),
            balanceAfterPaise: debit.balanceAfterPaise,
            postedAt: journal.postedAt.toISOString(),
          },
        };
      },
    });
  }

  return Object.freeze({ createTransfer });
}
