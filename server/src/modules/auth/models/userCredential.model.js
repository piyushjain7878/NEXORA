// user_credentials: one Argon2id hash per user. Kept apart from users, and the hash is never
// selected unless a query asks for it explicitly.
import mongoose from 'mongoose';

const userCredentialSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User' },
    // PHC string, e.g. "$argon2id$v=19$m=19456,t=2,p=1$...". Never the password.
    passwordHash: { type: String, required: true, select: false, match: /^\$argon2id\$/ },
    passwordChangedAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: 'user_credentials', strict: 'throw', versionKey: false },
);

userCredentialSchema.index({ userId: 1 }, { unique: true, name: 'uniq_user' });

export const UserCredential =
  mongoose.models.UserCredential ?? mongoose.model('UserCredential', userCredentialSchema);
