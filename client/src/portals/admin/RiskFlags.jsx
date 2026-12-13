// Transfer risk flags (GET /admin/risk-flags): rule-based, explainable, never blocking. Staff
// review each flag (POST /admin/risk-flags/:id/review); the review is audited.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useSession } from '../../auth/SessionProvider.jsx';
import { useApiResource, useMutation } from '../../auth/useApi.js';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  Field,
  LoadingBlock,
  Modal,
  Notice,
  PageHeader,
  Pagination,
} from '../../components/ui.jsx';
import { jsonBody } from '../../lib/api.js';
import { formatDateTime, groupAccountNumber, parsePageParam } from '../../lib/format.js';
import { formatPaise } from '../../lib/money.js';

export const RISK_TONE = { low: 'neutral', medium: 'warning', high: 'negative' };

const RULES = [
  ['HIGH_VALUE', 'Amount ₹50,000 or more', 40],
  ['NEW_PAYEE', 'Payee added less than 24 h earlier', 25],
  ['DRAINS_BALANCE', 'Uses 90% or more of the balance (₹1,000+)', 20],
  ['RAPID_TRANSFERS', '3+ transfers from one account in 10 min', 30],
];

function ReviewDialog({ flag, onClose, onDone }) {
  const { session } = useSession();
  const [note, setNote] = useState('');
  const [review, { pending, error }] = useMutation(() =>
    session.authorized(
      `/admin/risk-flags/${flag.id}/review`,
      jsonBody('POST', note.trim() ? { note: note.trim() } : {}),
    ),
  );
  return (
    <Modal
      title="Mark flag as reviewed"
      description={`${flag.reference} · ${formatPaise(flag.amountPaise)} · ${flag.customer.fullName}`}
      onClose={onClose}
      busy={pending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button loading={pending} onClick={() => review().then(onDone, () => {})}>
            Mark reviewed
          </Button>
        </>
      }
    >
      <ul className="mb-4 space-y-1 text-sm">
        {flag.reasons.map((r) => (
          <li key={r.code}>
            <span className="font-mono text-xs font-semibold">{r.code}</span> — {r.message}
          </li>
        ))}
      </ul>
      <Field label="Review note (optional)" hint="Stored with the flag. The review is audited.">
        {(props) => (
          <input
            {...props}
            className="input"
            maxLength={200}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Customer confirmed the payment (simulated)"
          />
        )}
      </Field>
      <div className="mt-3">
        <ErrorBanner error={error} />
      </div>
    </Modal>
  );
}

export function RiskFlagsPage() {
  const [params, setParams] = useSearchParams();
  const page = parsePageParam(params.get('page'));
  const status = params.get('status') ?? 'open';
  const level = params.get('level') ?? '';
  const [reviewing, setReviewing] = useState(null);
  const [notice, setNotice] = useState(null);
  const query = new URLSearchParams({
    page: String(page),
    pageSize: '15',
    ...(status !== 'all' ? { status } : {}),
    ...(level ? { level } : {}),
  });
  const flags = useApiResource(`/admin/risk-flags?${query}`);
  const list = flags.data ?? [];
  const apply = (next) =>
    setParams(Object.fromEntries(Object.entries({ status, level, ...next }).filter(([, v]) => v)));

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Risk flags"
        description="Transfers that matched a risk rule. Flags never block a transfer; they are queued here for review."
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {RULES.map(([code, label, weight]) => (
          <div key={code} className="rounded-xl border border-line bg-surface px-4 py-3">
            <p className="font-mono text-xs font-semibold text-ink">{code}</p>
            <p className="mt-1 text-xs text-ink-muted">
              {label} · weight {weight}
            </p>
          </div>
        ))}
      </div>
      <Card>
        <CardHeader
          title={
            flags.meta
              ? `${flags.meta.totalItems} flag${flags.meta.totalItems === 1 ? '' : 's'} · ${flags.meta.openCount} open`
              : 'Flags'
          }
          description="Level: high ≥ 60, medium ≥ 30, low below."
          actions={
            <>
              <select
                className="input w-auto py-2"
                aria-label="Filter by status"
                value={status}
                onChange={(e) => apply({ status: e.target.value, page: '' })}
              >
                <option value="open">Open</option>
                <option value="reviewed">Reviewed</option>
                <option value="all">All</option>
              </select>
              <select
                className="input w-auto py-2"
                aria-label="Filter by level"
                value={level}
                onChange={(e) => apply({ level: e.target.value, page: '' })}
              >
                <option value="">All levels</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </>
          }
        />
        {notice && (
          <div className="px-5 pt-4">
            <Notice tone="positive">{notice}</Notice>
          </div>
        )}
        {flags.error && (
          <div className="p-5">
            <ErrorBanner error={flags.error} onRetry={flags.reload} />
          </div>
        )}
        {flags.loading && !flags.data ? (
          <LoadingBlock rows={4} />
        ) : list.length === 0 ? (
          <EmptyState
            title={status === 'open' ? 'No open flags' : 'No flags match'}
            description="Flags appear when a transfer matches one of the rules above."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs font-semibold tracking-wide whitespace-nowrap text-ink-muted uppercase">
                  <th className="px-5 py-3">Raised</th>
                  <th className="px-5 py-3">Customer</th>
                  <th className="px-5 py-3">Transfer</th>
                  <th className="px-5 py-3">Reasons</th>
                  <th className="px-5 py-3">Level</th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody className={flags.loading ? 'opacity-60' : ''}>
                {list.map((f) => (
                  <tr key={f.id} className="border-b border-line/70 align-top last:border-0">
                    <td className="px-5 py-3 whitespace-nowrap text-ink-muted">
                      {formatDateTime(f.createdAt)}
                    </td>
                    <td className="px-5 py-3">
                      <span className="block font-medium whitespace-nowrap">
                        {f.customer.fullName}
                      </span>
                      <span className="font-mono text-xs whitespace-nowrap text-ink-muted">
                        {groupAccountNumber(f.account.accountNumber)}
                      </span>
                    </td>
                    <td className="px-5 py-3">
                      <span className="block font-semibold tabular-nums">
                        {formatPaise(f.amountPaise)}
                      </span>
                      <Link
                        to={`/admin/transactions?accountId=${f.account.id}`}
                        className="font-mono text-xs text-brand-600"
                      >
                        {f.reference}
                      </Link>
                    </td>
                    <td className="px-5 py-3">
                      <ul className="space-y-1">
                        {f.reasons.map((r) => (
                          <li key={r.code} className="text-xs">
                            <span className="font-mono font-semibold">{r.code}</span>
                            <span className="text-ink-muted"> — {r.message}</span>
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      <Badge tone={RISK_TONE[f.level]}>
                        {f.level} · {f.score}
                      </Badge>
                    </td>
                    <td className="px-5 py-3 text-right">
                      {f.status === 'open' ? (
                        <Button size="sm" variant="secondary" onClick={() => setReviewing(f)}>
                          Review
                        </Button>
                      ) : (
                        <span className="text-xs text-ink-muted" title={f.reviewNote || undefined}>
                          Reviewed {formatDateTime(f.reviewedAt)}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination
          meta={flags.meta}
          disabled={flags.loading}
          onPage={(p) => apply({ page: String(p) })}
        />
      </Card>
      {reviewing && (
        <ReviewDialog
          flag={reviewing}
          onClose={() => setReviewing(null)}
          onDone={() => {
            setNotice(`Flag on ${reviewing.reference} marked as reviewed.`);
            setReviewing(null);
            flags.reload();
          }}
        />
      )}
    </>
  );
}
