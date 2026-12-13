// idempotency_keys: one document per (user, Idempotency-Key). See idempotency.js.
// The raw key is never stored: _id is "<userId>:<sha256(key)>".
import mongoose from 'mongoose';

export const IDEMPOTENCY_STATUSES = Object.freeze(['processing', 'completed']);

const idempotencyKeySchema = new mongoose.Schema(
  {
    _id: { type: String, required: true, match: /^[0-9a-f]{24}:[0-9a-f]{64}$/ },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    // sha256 of the operation name and the canonical request body.
    fingerprint: { type: String, required: true, match: /^[0-9a-f]{64}$/ },
    status: { type: String, required: true, enum: IDEMPOTENCY_STATUSES },
    // Who is processing it, and until when (real time; a crashed request's claim can be taken over).
    leaseId: { type: String, default: null },
    leaseUntil: { type: Date, default: null },
    // The stored outcome, replayed for a repeated request.
    responseStatus: { type: Number, default: null },
    responseBody: { type: mongoose.Schema.Types.Mixed, default: null },
    responseError: { type: mongoose.Schema.Types.Mixed, default: null },
    createdAt: { type: Date, required: true },
    completedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { collection: 'idempotency_keys', strict: 'throw', versionKey: false },
);

idempotencyKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_expiry' });

export const IdempotencyKey =
  mongoose.models.IdempotencyKey ?? mongoose.model('IdempotencyKey', idempotencyKeySchema);
