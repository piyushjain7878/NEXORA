// Registers every financial-core model and creates its collections and indexes. Run at startup,
// before the first request, so uniqueness holds from the start and no transaction ever has to
// create a collection.
import { Beneficiary } from '../beneficiaries/beneficiary.model.js';
import { IdempotencyKey } from '../idempotency/idempotencyKey.model.js';
import { Journal, LedgerEntry } from '../ledger/ledger.models.js';
import { Notification } from '../notifications/notification.model.js';
import { RiskFlag } from '../risk/riskFlag.model.js';
import { Account } from './account.model.js';

export const BANKING_MODELS = Object.freeze([
  Account,
  Journal,
  LedgerEntry,
  Beneficiary,
  IdempotencyKey,
  RiskFlag,
  Notification,
]);

export async function ensureBankingIndexes() {
  await Promise.all(BANKING_MODELS.map((model) => model.createIndexes()));
}
