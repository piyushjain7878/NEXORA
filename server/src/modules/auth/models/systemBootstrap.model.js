// system_bootstrap: records one-time bootstrap actions. The fixed _id "admin" makes a second
// administrator bootstrap fail on the unique _id, even when two runs race. The document is written
// in the same transaction as the first admin user.
import mongoose from 'mongoose';

export const BOOTSTRAP_IDS = Object.freeze({ ADMIN: 'admin' });

const systemBootstrapSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true, enum: Object.values(BOOTSTRAP_IDS) },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User' },
    at: { type: Date, required: true },
  },
  { collection: 'system_bootstrap', strict: 'throw', versionKey: false },
);

export const SystemBootstrap =
  mongoose.models.SystemBootstrap ?? mongoose.model('SystemBootstrap', systemBootstrapSchema);
