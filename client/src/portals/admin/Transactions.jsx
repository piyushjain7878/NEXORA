// Transaction monitoring (GET /admin/transactions) with compensating reversals.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useSession } from '../../auth/SessionProvider.jsx';
import { useApiResource } from '../../auth/useApi.js';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  Field,
  LoadingBlock,
  Notice,
  PageHeader,
  Pagination,
} from '../../components/ui.jsx';
import { jsonBody } from '../../lib/api.js';
import {
  formatDateTime,
  groupAccountNumber,
  parsePageParam,
  TRANSACTION_TYPE_LABELS,
  typeLabel,
} from '../../lib/format.js';
import { formatPaise } from '../../lib/money.js';
import { RISK_TONE } from './RiskFlags.jsx';
import { StepUpDialog } from './StepUpDialog.jsx';

const REVERSIBLE = new Set(['opening_credit', 'deposit', 'transfer']);

function Party({ party }) {
  if (!party) return <span className="text-ink-muted">—</span>;
  return (
    <span>
      <span className="block font-medium whitespace-nowrap text-ink">
        {party.ownerName ?? 'Unknown'}
      </span>
      <span className="font-mono text-xs whitespace-nowrap text-ink-muted">
        {party.kind === 'system' ? 'system account' : groupAccountNumber(party.accountNumber)}
      </span>
    </span>
  );
}

function ReverseDialog({ txn, onClose, onDone }) {
  const { session } = useSession();
  const [reason, setReason] = useState('');
  return (
    <StepUpDialog
      title="Reverse transaction"
      description={`Posts a compensating journal of ${formatPaise(txn.amountPaise)} from ${txn.to?.ownerName} back to ${txn.from?.ownerName}. The original stays unchanged. Refused if the recipient no longer has the funds.`}
      confirmLabel="Reverse"
      variant="danger"
      canSubmit={reason.trim().length > 0}
      onClose={onClose}
      onDone={({ data }) => onDone(`Reversed ${txn.reference} with ${data.reference}.`)}
      perform={({ keyFor }) => {
        const body = { reason: reason.trim() };
        return session.authorized(
          `/admin/transactions/${txn.id}/reversal`,
          jsonBody('POST', body, { 'Idempotency-Key': keyFor(`${txn.id}:${body.reason}`) }),
        );
      }}
    >
      <Field label="Reason" hint="Recorded on the reversal journal and in the audit log.">
        {(props) => (
          <input
            {...props}
            className="input"
            maxLength={120}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Customer dispute upheld"
          />
        )}
      </Field>
    </StepUpDialog>
  );
}

export function TransactionsMonitorPage() {
  const [params, setParams] = useSearchParams();
  const page = parsePageParam(params.get('page'));
  const type = params.get('type') ?? '';
  const accountId = params.get('accountId') ?? '';
  const [reversing, setReversing] = useState(null);
  const [notice, setNotice] = useState(null);
  const query = new URLSearchParams({
    page: String(page),
    pageSize: '15',
    ...(type ? { type } : {}),
    ...(accountId ? { accountId } : {}),
  });
  const txns = useApiResource(`/admin/transactions?${query}`);
  const list = txns.data ?? [];

  const setFilter = (patch) => {
    const next = { type, accountId, ...patch };
    setParams(Object.fromEntries(Object.entries(next).filter(([, v]) => v)));
  };

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Transaction monitoring"
        description="Every posted journal in the ledger, newest first."
      />
      <Card>
        <CardHeader
          title={`${txns.meta?.totalItems ?? '…'} journals`}
          actions={
            <>
              {accountId && (
                <button
                  type="button"
                  onClick={() => setFilter({ accountId: '' })}
                  className="rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-100"
                >
                  Account …{accountId.slice(-6)} ✕
                </button>
              )}
              <select
                className="input w-auto py-2"
                aria-label="Filter by type"
                value={type}
                onChange={(e) => setFilter({ type: e.target.value })}
              >
                <option value="">All types</option>
                {Object.entries(TRANSACTION_TYPE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <Button variant="ghost" size="sm" onClick={txns.reload}>
                Refresh
              </Button>
            </>
          }
        />
        {notice && (
          <div className="px-5 pt-4">
            <Notice tone="positive">{notice}</Notice>
          </div>
        )}
        {txns.error && (
          <div className="p-5">
            <ErrorBanner error={txns.error} onRetry={txns.reload} />
          </div>
        )}
        {txns.loading && !txns.data ? (
          <LoadingBlock rows={6} />
        ) : list.length === 0 ? (
          <EmptyState title="No transactions match" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs font-semibold tracking-wide whitespace-nowrap text-ink-muted uppercase">
                  <th className="px-5 py-3">Reference · posted</th>
                  <th className="px-5 py-3">From (debit)</th>
                  <th className="px-5 py-3">To (credit)</th>
                  <th className="px-5 py-3 text-right">Amount</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody className={txns.loading ? 'opacity-60' : ''}>
                {list.map((t) => (
                  <tr key={t.id} className="border-b border-line/70 align-top last:border-0">
                    <td className="px-5 py-3">
                      <span className="font-mono text-xs">{t.reference}</span>
                      <span className="block text-xs whitespace-nowrap text-ink-muted">
                        {formatDateTime(t.postedAt)}
                      </span>
                      <span className="mt-1 block">
                        <Badge
                          tone={
                            t.type === 'reversal'
                              ? 'warning'
                              : t.type === 'transfer'
                                ? 'brand'
                                : 'neutral'
                          }
                        >
                          {typeLabel(t.type)}
                        </Badge>
                      </span>
                      {t.description && (
                        <span className="mt-1 block max-w-[220px] truncate text-xs text-ink-muted">
                          {t.description}
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <Party party={t.from} />
                    </td>
                    <td className="px-5 py-3">
                      <Party party={t.to} />
                    </td>
                    <td className="px-5 py-3 text-right font-semibold tabular-nums">
                      {formatPaise(t.amountPaise)}
                    </td>
                    <td className="px-5 py-3">
                      {t.reversedBy ? (
                        <Badge tone="warning">Reversed · {t.reversedBy}</Badge>
                      ) : t.reversalOf ? (
                        <Badge>Compensating entry</Badge>
                      ) : (
                        <Badge tone="positive">Posted</Badge>
                      )}
                      {t.risk && (
                        <Link
                          to={`/admin/risk-flags?status=${t.risk.status}`}
                          title={t.risk.codes.join(', ')}
                          className="mt-1 block no-underline"
                        >
                          <Badge tone={RISK_TONE[t.risk.level]}>
                            Risk {t.risk.level}
                            {t.risk.status === 'reviewed' ? ' · reviewed' : ''}
                          </Badge>
                        </Link>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {REVERSIBLE.has(t.type) && !t.reversedBy && (
                        <Button size="sm" variant="dangerOutline" onClick={() => setReversing(t)}>
                          Reverse
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination
          meta={txns.meta}
          disabled={txns.loading}
          onPage={(p) =>
            setParams(
              Object.fromEntries(
                Object.entries({ type, accountId, page: String(p) }).filter(([, v]) => v),
              ),
            )
          }
        />
      </Card>
      {reversing && (
        <ReverseDialog
          txn={reversing}
          onClose={() => setReversing(null)}
          onDone={(message) => {
            setReversing(null);
            setNotice(message);
            txns.reload();
          }}
        />
      )}
    </>
  );
}
