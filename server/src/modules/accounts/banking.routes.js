// HTTP routes for the financial core. Thin: authenticate (bearer), authorize (banking matrix,
// deny by default), validate, then call a service. Customer routes act only on the caller's own
// data; admin routes need an admin permission and, for changes, a step-up grant.
//
//   /accounts         POST open · GET list · GET /:accountId · GET /:accountId/transactions
//   /transfers        POST (Idempotency-Key required)
//   /beneficiaries    POST · GET · PATCH /:beneficiaryId · DELETE /:beneficiaryId
//   /notifications    GET · POST /read-all · POST /:notificationId/read
//   /admin/customers, /admin/transactions, /admin/ledger/reconciliation,
//   /admin/accounts/:accountId/status, /admin/accounts/:accountId/deposits,
//   /admin/transactions/:journalId/reversal, /admin/risk-flags, /admin/risk-flags/:flagId/review
import { Router } from 'express';
import { created, ok } from '../../lib/response.js';
import { validate } from '../../middleware/validate.js';
import { authenticateBearer, authorize } from '../auth/auth.middleware.js';
import { hasPermission, PERMISSIONS } from '../auth/permissions.js';
import { createBeneficiariesService } from '../beneficiaries/beneficiaries.service.js';
import { createNotificationsService } from '../notifications/notifications.service.js';
import { createRiskService } from '../risk/risk.service.js';
import { readIdempotencyKey, sendIdempotent } from '../idempotency/idempotency.js';
import { createTransfersService } from '../transfers/transfers.service.js';
import { createAccountsService } from './accounts.service.js';
import { createAdminBankingService } from './admin.banking.service.js';
import { BANKING_PERMISSIONS as P, hasBankingPermission } from './banking.permissions.js';
import {
  accountParamsSchema,
  accountStatusSchema,
  beneficiaryParamsSchema,
  createBeneficiarySchema,
  customersQuerySchema,
  depositSchema,
  historyQuerySchema,
  journalParamsSchema,
  notificationParamsSchema,
  notificationsQuerySchema,
  openAccountSchema,
  reversalSchema,
  riskFlagParamsSchema,
  riskFlagsQuerySchema,
  riskReviewSchema,
  transactionsQuerySchema,
  transferSchema,
  updateBeneficiarySchema,
} from './banking.schemas.js';

const noContent = (res) => res.status(204).end();

/**
 * @param {ReturnType<import('../auth/auth.context.js').createAuthContext>} ctx
 * @param {ReturnType<import('../auth/auth.service.js').createAuthService>} authService
 * @param {{ openingCreditPaise: number }} bankingConfig
 */
export function bankingRoutes(ctx, authService, bankingConfig) {
  const { clock } = ctx;
  const accounts = createAccountsService({ clock, ...bankingConfig });
  const transfers = createTransfersService({ clock });
  const beneficiaries = createBeneficiariesService({ clock });
  const admin = createAdminBankingService(ctx);
  const notifications = createNotificationsService({ clock });
  const risk = createRiskService(ctx);

  const bearer = authenticateBearer(ctx, authService);
  const can = (permission) => authorize(ctx, permission, hasBankingPermission);
  const canAuth = (permission) => authorize(ctx, permission, hasPermission);

  // ----- customer: accounts -----
  const accountRouter = Router();
  accountRouter.use(bearer);
  accountRouter.post(
    '/',
    can(P.ACCOUNT_OPEN_OWN),
    validate({ body: openAccountSchema }),
    async (req, res) => {
      created(res, await accounts.openAccount(req.auth.user, req.validated.body));
    },
  );
  accountRouter.get('/', can(P.ACCOUNT_READ_OWN), async (req, res) => {
    ok(res, await accounts.listAccounts(req.auth.user));
  });
  accountRouter.get(
    '/:accountId',
    can(P.ACCOUNT_READ_OWN),
    validate({ params: accountParamsSchema }),
    async (req, res) => {
      ok(res, await accounts.getAccount(req.auth.user, req.validated.params.accountId));
    },
  );
  accountRouter.get(
    '/:accountId/transactions',
    can(P.ACCOUNT_READ_OWN),
    validate({ params: accountParamsSchema, query: historyQuerySchema }),
    async (req, res) => {
      const { items, meta } = await accounts.history(
        req.auth.user,
        req.validated.params.accountId,
        req.validated.query,
      );
      ok(res, items, { meta });
    },
  );

  // ----- customer: transfers -----
  const transferRouter = Router();
  transferRouter.use(bearer);
  transferRouter.post(
    '/',
    can(P.TRANSFER_CREATE_OWN),
    validate({ body: transferSchema }),
    async (req, res) => {
      const key = readIdempotencyKey(req);
      sendIdempotent(res, await transfers.createTransfer(req.auth, req.validated.body, key));
    },
  );

  // ----- customer: beneficiaries -----
  const beneficiaryRouter = Router();
  beneficiaryRouter.use(bearer, can(P.BENEFICIARY_MANAGE_OWN));
  beneficiaryRouter.post('/', validate({ body: createBeneficiarySchema }), async (req, res) => {
    created(res, await beneficiaries.create(req.auth.user, req.validated.body));
  });
  beneficiaryRouter.get('/', async (req, res) => {
    ok(res, await beneficiaries.list(req.auth.user));
  });
  beneficiaryRouter.patch(
    '/:beneficiaryId',
    validate({ params: beneficiaryParamsSchema, body: updateBeneficiarySchema }),
    async (req, res) => {
      ok(
        res,
        await beneficiaries.rename(
          req.auth.user,
          req.validated.params.beneficiaryId,
          req.validated.body,
        ),
      );
    },
  );
  beneficiaryRouter.delete(
    '/:beneficiaryId',
    validate({ params: beneficiaryParamsSchema }),
    async (req, res) => {
      await beneficiaries.remove(req.auth.user, req.validated.params.beneficiaryId);
      noContent(res);
    },
  );

  // ----- customer: notifications -----
  const notificationRouter = Router();
  notificationRouter.use(bearer, can(P.NOTIFICATION_READ_OWN));
  notificationRouter.get('/', validate({ query: notificationsQuerySchema }), async (req, res) => {
    const { items, meta } = await notifications.list(req.auth.user, req.validated.query);
    ok(res, items, { meta });
  });
  notificationRouter.post('/read-all', async (req, res) => {
    await notifications.markAllRead(req.auth.user);
    noContent(res);
  });
  notificationRouter.post(
    '/:notificationId/read',
    validate({ params: notificationParamsSchema }),
    async (req, res) => {
      await notifications.markRead(req.auth.user, req.validated.params.notificationId);
      noContent(res);
    },
  );

  // ----- admin -----
  const adminRouter = Router();
  adminRouter.get(
    '/risk-flags',
    bearer,
    can(P.LEDGER_READ_ANY),
    validate({ query: riskFlagsQuerySchema }),
    async (req, res) => {
      const { items, meta } = await risk.listFlags(req.validated.query);
      ok(res, items, { meta });
    },
  );
  adminRouter.post(
    '/risk-flags/:flagId/review',
    bearer,
    can(P.ACCOUNT_MANAGE_ANY),
    validate({ params: riskFlagParamsSchema, body: riskReviewSchema }),
    async (req, res) => {
      ok(res, await risk.review(req.auth, req.validated.params.flagId, req.validated.body, req));
    },
  );
  adminRouter.get(
    '/customers',
    bearer,
    canAuth(PERMISSIONS.USER_READ_ANY),
    validate({ query: customersQuerySchema }),
    async (req, res) => {
      const { items, meta } = await admin.listCustomers(req.validated.query);
      ok(res, items, { meta });
    },
  );
  adminRouter.get(
    '/transactions',
    bearer,
    can(P.LEDGER_READ_ANY),
    validate({ query: transactionsQuerySchema }),
    async (req, res) => {
      const { items, meta } = await admin.listTransactions(req.validated.query);
      ok(res, items, { meta });
    },
  );
  adminRouter.get('/ledger/reconciliation', bearer, can(P.LEDGER_READ_ANY), async (_req, res) => {
    ok(res, await admin.reconcile());
  });
  adminRouter.patch(
    '/accounts/:accountId/status',
    bearer,
    can(P.ACCOUNT_MANAGE_ANY),
    validate({ params: accountParamsSchema, body: accountStatusSchema }),
    async (req, res) => {
      ok(
        res,
        await admin.setAccountStatus(
          req.auth,
          req.validated.params.accountId,
          req.validated.body,
          req,
        ),
      );
    },
  );
  adminRouter.post(
    '/accounts/:accountId/deposits',
    bearer,
    can(P.LEDGER_POST_ANY),
    validate({ params: accountParamsSchema, body: depositSchema }),
    async (req, res) => {
      const key = readIdempotencyKey(req);
      sendIdempotent(
        res,
        await admin.deposit(req.auth, req.validated.params.accountId, req.validated.body, key, req),
      );
    },
  );
  adminRouter.post(
    '/transactions/:journalId/reversal',
    bearer,
    can(P.LEDGER_REVERSE_ANY),
    validate({ params: journalParamsSchema, body: reversalSchema }),
    async (req, res) => {
      const key = readIdempotencyKey(req);
      sendIdempotent(
        res,
        await admin.reverse(req.auth, req.validated.params.journalId, req.validated.body, key, req),
      );
    },
  );

  return { accountRouter, transferRouter, beneficiaryRouter, notificationRouter, adminRouter };
}
