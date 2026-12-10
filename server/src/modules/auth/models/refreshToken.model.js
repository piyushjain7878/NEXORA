// refresh_tokens: one document per issued refresh token. Only the SHA-256 hash of the cookie value
// is stored; the plaintext exists only in the response that sets the cookie.
//
// The unique (sessionId, generation) index is a database-level guarantee that a session can never
// have two tokens of the same generation, so two concurrent rotations cannot both issue a
// successor even if the application check were bypassed.
import mongoose from 'mongoose';

const refreshTokenSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true, match: /^[0-9a-f]{64}$/ },
    sessionId: { type: String, required: true, ref: 'AuthSession' },
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User' },
    generation: { type: Number, required: true, min: 0 },
    issuedAt: { type: Date, required: true },
    // Set when this token is replaced by generation + 1. The grace window starts here.
    rotatedAt: { type: Date, default: null },
  },
  { collection: 'refresh_tokens', strict: 'throw', versionKey: false },
);

refreshTokenSchema.index({ tokenHash: 1 }, { unique: true, name: 'uniq_token_hash' });
refreshTokenSchema.index(
  { sessionId: 1, generation: 1 },
  { unique: true, name: 'uniq_session_generation' },
);

export const RefreshToken =
  mongoose.models.RefreshToken ?? mongoose.model('RefreshToken', refreshTokenSchema);
