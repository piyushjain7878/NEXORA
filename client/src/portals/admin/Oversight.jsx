// Ledger reconciliation (GET /admin/ledger/reconciliation) and the security audit log
// (GET /admin/security-events).
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useApiResource } from '../../auth/useApi.js';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  LoadingBlock,
  Modal,
  PageHeader,
  Pagination,
} from '../../components/ui.jsx';
import { formatDateTime, parsePageParam } from '../../lib/format.js';
import { formatPaise } from '../../lib/money.js';

const CHECKS = [
  ['unbalancedJournals', 'Every journal’s debits equal its credits'],
  ['incompleteJournals', 'Every journal has all of its ledger lines'],
  ['mismatchedAccounts', 'Every cached balance equals the sum of its ledger lines'],
];

export function ReconciliationPage() {
  const report = useApiResource('/admin/ledger/reconciliation');
  const r = report.data;
  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Ledger reconciliation"
        description="Recomputes the whole ledger from its immutable entries and compares it with every account balance."
        actions={
          <Button onClick={report.reload} loading={report.loading}>
            Run check again
          </Button>
        }
      />
      <ErrorBanner error={report.error} onRetry={report.reload} />
      {!r ? (
        <Card>
          <LoadingBlock rows={3} />
        </Card>
      ) : (
        <div className="space-y-4">
          <div
            className={`rounded-2xl p-6 ${r.balanced ? 'bg-navy-950 text-white' : 'border border-negative/30 bg-negative-50 text-negative'}`}
          >
            <p className="text-xs font-semibold tracking-wider uppercase opacity-80">Result</p>
            <p className="mt-2 text-2xl font-semibold">
              {r.balanced ? 'Ledger is balanced' : 'Ledger needs investigation'}
            </p>
            <p className={`mt-1 text-sm ${r.balanced ? 'text-navy-200' : ''}`}>
              {r.journalCount} journals across {r.accountCount} accounts · sum of all balances{' '}
              {formatPaise(r.totalBalancePaise)} (must be ₹0.00)
            </p>
          </div>
          <Card>
            <CardHeader title="Checks" />
            <ul className="divide-y divide-line">
              {CHECKS.map(([key, label]) => (
                <li
                  key={key}
                  className="flex items-center justify-between gap-4 px-5 py-3.5 text-sm"
                >
                  <span>{label}</span>
                  {r[key].length === 0 ? (
                    <Badge tone="positive">Pass</Badge>
                  ) : (
                    <Badge tone="negative">{r[key].length} failing</Badge>
                  )}
                </li>
              ))}
              <li className="flex items-center justify-between gap-4 px-5 py-3.5 text-sm">
                <span>All balances sum to zero (double entry)</span>
                <Badge tone={r.totalBalancePaise === 0 ? 'positive' : 'negative'}>
                  {r.totalBalancePaise === 0 ? 'Pass' : formatPaise(r.totalBalancePaise)}
                </Badge>
              </li>
            </ul>
          </Card>
        </div>
      )}
    </>
  );
}

const EVENT_TYPES = [
  'register',
  'login_success',
  'login_failure',
  'login_throttled',
  'suspicious_login',
  'token_rotated',
  'refresh_failure',
  'refresh_race',
  'refresh_token_reuse',
  'logout',
  'logout_all',
  'session_revoked',
  'admin_sessions_revoked',
  'session_locked',
  'session_unlocked',
  'unlock_failure',
  'step_up_success',
  'step_up_failure',
  'password_changed',
  'password_change_failure',
  'authz_denied',
  'csrf_rejected',
  'admin_bootstrap',
  'account_status_changed',
  'admin_deposit',
  'admin_reversal',
  'risk_flag_reviewed',
];

const SEVERITY_TONE = { info: 'neutral', warning: 'warning', high: 'negative' };
const OUTCOME_TONE = { success: 'positive', failure: 'warning', blocked: 'negative' };

export function SecurityEventsPage() {
  const [params, setParams] = useSearchParams();
  const page = parsePageParam(params.get('page'));
  const type = params.get('type') ?? '';
  const userId = params.get('userId') ?? '';
  const [userInputState, setUserInputState] = useState({ userId, value: userId });
  const userInput = userInputState.userId === userId ? userInputState.value : userId;
  const [selected, setSelected] = useState(null);
  const userIdValid = !userInput || /^[0-9a-f]{24}$/.test(userInput.trim());
  const query = new URLSearchParams({
    page: String(page),
    pageSize: '20',
    ...(type ? { type } : {}),
    ...(userId ? { userId } : {}),
  });
  const events = useApiResource(`/admin/security-events?${query}`);
  const list = events.data ?? [];
  const apply = (next) =>
    setParams(Object.fromEntries(Object.entries({ type, userId, ...next }).filter(([, v]) => v)));

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Security events"
        description="Append-only audit log of authentication, authorization and privileged actions. It never contains passwords, tokens or IP addresses."
      />
      <Card>
        <CardHeader
          title={`${events.meta?.totalItems ?? '…'} events`}
          actions={
            <>
              <select
                className="input w-auto py-2"
                aria-label="Filter by event type"
                value={type}
                onChange={(e) => apply({ type: e.target.value, page: '' })}
              >
                <option value="">All event types</option>
                {EVENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (userIdValid) apply({ userId: userInput.trim(), page: '' });
                }}
              >
                <input
                  className="input w-56 py-2 font-mono text-xs"
                  placeholder="User ID (24 hex)"
                  aria-label="Filter by user ID"
                  aria-invalid={userIdValid ? undefined : 'true'}
                  value={userInput}
                  onChange={(e) => setUserInputState({ userId, value: e.target.value })}
                />
                <Button type="submit" size="sm" variant="secondary" disabled={!userIdValid}>
                  Filter
                </Button>
              </form>
            </>
          }
        />
        {events.error && (
          <div className="p-5">
            <ErrorBanner error={events.error} onRetry={events.reload} />
          </div>
        )}
        {events.loading && !events.data ? (
          <LoadingBlock rows={6} />
        ) : list.length === 0 ? (
          <EmptyState title="No events match these filters" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs font-semibold tracking-wide text-ink-muted uppercase">
                  <th className="px-5 py-3">Time</th>
                  <th className="px-5 py-3">Event</th>
                  <th className="px-5 py-3">Outcome</th>
                  <th className="px-5 py-3">Severity</th>
                  <th className="px-5 py-3">User</th>
                </tr>
              </thead>
              <tbody className={events.loading ? 'opacity-60' : ''}>
                {list.map((e) => (
                  <tr
                    key={e.id}
                    tabIndex={0}
                    onClick={() => setSelected(e)}
                    onKeyDown={(k) => k.key === 'Enter' && setSelected(e)}
                    className="cursor-pointer border-b border-line/70 last:border-0 hover:bg-canvas"
                  >
                    <td className="px-5 py-3 whitespace-nowrap text-ink-muted">
                      {formatDateTime(e.at)}
                    </td>
                    <td className="px-5 py-3 font-mono text-xs font-semibold">{e.type}</td>
                    <td className="px-5 py-3">
                      <Badge tone={OUTCOME_TONE[e.outcome]}>{e.outcome}</Badge>
                    </td>
                    <td className="px-5 py-3">
                      <Badge tone={SEVERITY_TONE[e.severity]}>{e.severity}</Badge>
                    </td>
                    <td className="px-5 py-3 font-mono text-xs text-ink-muted">
                      {e.userId ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination
          meta={events.meta}
          disabled={events.loading}
          onPage={(p) => apply({ page: String(p) })}
        />
      </Card>
      {selected && (
        <Modal
          title={selected.type}
          description={formatDateTime(selected.at)}
          onClose={() => setSelected(null)}
          wide
          footer={
            <Button variant="secondary" onClick={() => setSelected(null)}>
              Close
            </Button>
          }
        >
          <pre className="overflow-x-auto rounded-xl bg-navy-950 p-4 font-mono text-xs leading-relaxed text-navy-200">
            {JSON.stringify(selected, null, 2)}
          </pre>
        </Modal>
      )}
    </>
  );
}
