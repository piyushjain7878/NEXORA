// auth_sessions: one document per login. The session ID is a random UUID; it appears in access
// tokens (sid) and is checked on every authenticated request, so revocation is immediate.
//
// No TTL index: expiry rules read the injected clock, and a TTL monitor working on real time
// could delete documents that the application (or QA, with a moved clock) still considers live.
// Retention of old sessions is recorded as a limitation (docs/limitations.md).
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';

export const SESSION_REVOKED_REASONS = Object.freeze([
  'logout',
  'logout_all',
  'user_revoked',
  'admin_revoked',
  'password_changed',
  'refresh_token_reuse',
  'replaced_by_login',
  'secret_failures',
]);

const authSessionSchema = new mongoose.Schema(
  {
    _id: { type: String, default: () => randomUUID() },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User' },
    createdAt: { type: Date, required: true },
    authenticatedAt: { type: Date, required: true },
    // Fixed at login; nothing extends it.
    absoluteExpiresAt: { type: Date, required: true },
    // min(now + 24 h, absoluteExpiresAt), moved on login, refresh and unlock.
    idleExpiresAt: { type: Date, required: true },
    // Last recorded activity (60 s granularity); drives the 15-minute server lock.
    lastActivityAt: { type: Date, required: true },
    lockedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, enum: [...SESSION_REVOKED_REASONS, null], default: null },
    // Generation of the only refresh token that may rotate. Rotation is a compare-and-swap on it.
    currentGeneration: { type: Number, required: true, min: 0, default: 0 },
    // Single-use step-up grant: set on a successful step-up, cleared when a protected operation
    // accepts it. Valid while now < stepUpValidUntil.
    stepUpValidUntil: { type: Date, default: null },
    // Shared per-session counter for step-up and unlock failures; the 5th revokes the session.
    secretFailures: { type: Number, required: true, min: 0, default: 0 },
    secretLastFailureAt: { type: Date, default: null },
    // Display only, truncated to 200 characters. IPs are stored only as keyed hashes.
    userAgent: { type: String, maxlength: 200, default: '' },
    ipHash: { type: String, default: null },
  },
  { collection: 'auth_sessions', strict: 'throw', versionKey: false },
);

authSessionSchema.index({ userId: 1, createdAt: -1 }, { name: 'by_user_newest' });

export const AuthSession =
  mongoose.models.AuthSession ?? mongoose.model('AuthSession', authSessionSchema);
