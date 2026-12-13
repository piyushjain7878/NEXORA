// beneficiaries: a customer's saved payees. Each points at another customer's account; the payee
// account ID is internal and never returned to the client.
import mongoose from 'mongoose';

const beneficiarySchema = new mongoose.Schema(
  {
    ownerUserId: { type: mongoose.Schema.Types.ObjectId, required: true },
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true },
    nickname: { type: String, required: true, trim: true, minlength: 1, maxlength: 50 },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: 'beneficiaries', strict: 'throw', versionKey: false },
);

beneficiarySchema.index(
  { ownerUserId: 1, accountId: 1 },
  { unique: true, name: 'uniq_owner_payee' },
);
beneficiarySchema.index({ ownerUserId: 1, createdAt: -1 }, { name: 'by_owner' });

export const Beneficiary =
  mongoose.models.Beneficiary ?? mongoose.model('Beneficiary', beneficiarySchema);
