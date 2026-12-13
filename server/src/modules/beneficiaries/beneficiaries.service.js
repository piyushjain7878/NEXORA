// Saved payees. Every operation is scoped to the caller; another customer's beneficiary answers
// 404, like one that does not exist.
import { inList, toObjectId } from '../../db/query.js';
import { AppError } from '../../lib/errors.js';
import { Account } from '../accounts/account.model.js';
import { beneficiaryView } from '../accounts/banking.views.js';
import { User } from '../auth/models/index.js';
import { Beneficiary } from './beneficiary.model.js';

export const MAX_BENEFICIARIES = 50;

export function createBeneficiariesService({ clock }) {
  async function payeeOf(beneficiary) {
    const account = await Account.findById(beneficiary.accountId).lean();
    const owner = account?.ownerUserId
      ? await User.findById(account.ownerUserId).select('fullName').lean()
      : null;
    return beneficiaryView(beneficiary, account, owner);
  }

  async function findOwn(user, beneficiaryId) {
    const beneficiary = await Beneficiary.findOne({
      _id: toObjectId(beneficiaryId),
      ownerUserId: user._id,
    }).lean();
    if (!beneficiary) throw AppError.notFound('Beneficiary not found');
    return beneficiary;
  }

  async function create(user, { accountNumber, nickname }) {
    const account = await Account.findOne({ accountNumber, kind: 'customer' }).lean();
    if (!account || account.status === 'closed') {
      throw AppError.notFound('No customer account with that number');
    }
    if (String(account.ownerUserId) === String(user._id)) {
      throw AppError.unprocessable(
        'This is one of your own accounts. Transfer to it directly instead.',
      );
    }
    const count = await Beneficiary.countDocuments({ ownerUserId: user._id });
    if (count >= MAX_BENEFICIARIES) {
      throw AppError.unprocessable(`You can save at most ${MAX_BENEFICIARIES} beneficiaries`);
    }
    const now = new Date(clock.now());
    let beneficiary;
    try {
      beneficiary = await Beneficiary.create({
        ownerUserId: user._id,
        accountId: account._id,
        nickname,
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      if (err?.code === 11000) throw AppError.conflict('This payee is already saved');
      throw err;
    }
    const owner = await User.findById(account.ownerUserId).select('fullName').lean();
    return beneficiaryView(beneficiary.toObject(), account, owner);
  }

  async function list(user) {
    const beneficiaries = await Beneficiary.find({ ownerUserId: user._id })
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    if (beneficiaries.length === 0) return [];

    const accounts = await Account.find({
      _id: inList(beneficiaries.map((b) => b.accountId)),
    }).lean();
    const ownerIds = accounts.map((a) => a.ownerUserId).filter(Boolean);
    const owners =
      ownerIds.length > 0
        ? await User.find({ _id: inList(ownerIds) })
            .select('fullName')
            .lean()
        : [];
    const accountById = new Map(accounts.map((a) => [String(a._id), a]));
    const ownerById = new Map(owners.map((u) => [String(u._id), u]));

    return beneficiaries.map((beneficiary) => {
      const account = accountById.get(String(beneficiary.accountId)) ?? null;
      const owner = account?.ownerUserId
        ? (ownerById.get(String(account.ownerUserId)) ?? null)
        : null;
      return beneficiaryView(beneficiary, account, owner);
    });
  }

  async function rename(user, beneficiaryId, { nickname }) {
    const beneficiary = await findOwn(user, beneficiaryId);
    const updatedAt = new Date(clock.now());
    await Beneficiary.updateOne(
      { _id: beneficiary._id, ownerUserId: user._id },
      { $set: { nickname, updatedAt } },
    );
    return payeeOf({ ...beneficiary, nickname, updatedAt });
  }

  async function remove(user, beneficiaryId) {
    const result = await Beneficiary.deleteOne({
      _id: toObjectId(beneficiaryId),
      ownerUserId: user._id,
    });
    if (result.deletedCount !== 1) throw AppError.notFound('Beneficiary not found');
  }

  return Object.freeze({ create, list, rename, remove });
}
