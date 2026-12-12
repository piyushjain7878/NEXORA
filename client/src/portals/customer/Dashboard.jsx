// Customer dashboard. Every figure comes from the API: the account list and the first page of each
// account's statement. Nothing here is computed from floats or invented.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useSession } from '../../auth/SessionProvider.jsx';
import { useApiResource } from '../../auth/useApi.js';
import { Icon } from '../../components/AppShell.jsx';
import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  LoadingBlock,
  Money,
  Skeleton,
} from '../../components/ui.jsx';
import { formatDateTime, groupAccountNumber, typeLabel } from '../../lib/format.js';
import { formatPaise, sumPaise } from '../../lib/money.js';
import { AccountCard, MAX_ACCOUNTS, OpenAccountButton } from './Accounts.jsx';

function greeting(date = new Date()) {
  const hour = date.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/** The newest movements across all accounts (first statement page of each, merged). */
function useRecentActivity(accounts, limit = 6) {
  const { session } = useSession();
  const [state, setState] = useState({ key: null, items: null, error: null });
  const key = accounts ? accounts.map((a) => `${a.id}:${a.balancePaise}`).join(',') : null;

  useEffect(() => {
    if (!accounts || accounts.length === 0) return undefined;
    let cancelled = false;
    Promise.all(
      accounts.map((a) =>
        session
          .authorized(`/accounts/${a.id}/transactions?page=1&pageSize=${limit}`)
          .then(({ data }) => data.map((entry) => ({ ...entry, account: a }))),
      ),
    ).then(
      (lists) => {
        if (cancelled) return;
        const merged = lists
          .flat()
          .sort((x, y) => (x.postedAt < y.postedAt ? 1 : x.postedAt > y.postedAt ? -1 : 0))
          .slice(0, limit);
        setState({ key, items: merged, error: null });
      },
      (error) => !cancelled && setState({ key, items: null, error }),
    );
    return () => {
      cancelled = true;
    };
    // `key` captures the accounts that matter; the array identity changes on every load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, session, limit]);

  if (accounts && accounts.length === 0) return { items: [], error: null };
  // Keep showing the previous list while a refresh for changed balances runs.
  return { items: state.items, error: state.key === key ? state.error : null };
}

const QUICK_ACTIONS = [
  { to: '/app/transfer', icon: 'transfer', label: 'Transfer money', amber: true },
  { to: '/app/beneficiaries', icon: 'payees', label: 'Manage payees' },
  { to: '/app/transactions', icon: 'history', label: 'Statements' },
  { to: '/app/security', icon: 'security', label: 'Security' },
];

export function Dashboard() {
  const { state } = useSession();
  const accounts = useApiResource('/accounts');
  const list = accounts.data;
  const recent = useRecentActivity(list);
  const total = list ? sumPaise(list.map((a) => a.balancePaise)) : null;
  const available = list ? sumPaise(list.map((a) => a.availableBalancePaise)) : null;
  const frozen = list?.filter((a) => a.status !== 'active') ?? [];

  return (
    <>
      <header className="mb-6">
        <p className="text-sm text-ink-muted">{greeting()},</p>
        <h1 className="text-2xl font-semibold tracking-tight text-ink">{state.user?.fullName}</h1>
      </header>

      <ErrorBanner error={accounts.error} onRetry={accounts.reload} />

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <section className="relative overflow-hidden rounded-2xl bg-navy-950 p-6 text-white">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 -right-24 size-64 rounded-full bg-brand-500/20 blur-3xl"
          />
          <p className="text-xs font-semibold tracking-wider text-navy-300 uppercase">
            Total balance
          </p>
          {list ? (
            <>
              <p className="mt-2 text-4xl font-semibold tracking-tight tabular-nums">
                {formatPaise(total)}
              </p>
              <p className="mt-1 text-sm text-navy-200">
                Available {formatPaise(available)} across {list.length}{' '}
                {list.length === 1 ? 'account' : 'accounts'}
              </p>
            </>
          ) : (
            <Skeleton className="mt-3 h-10 w-56 bg-navy-700" />
          )}
          <div className="mt-6 flex flex-wrap gap-2">
            {list?.length > 0 && (
              <Link
                to="/app/transfer"
                className="rounded-lg bg-amber-500 px-4 py-2 text-sm font-semibold text-navy-950 no-underline transition-colors hover:bg-amber-400"
              >
                Transfer money
              </Link>
            )}
            {list && list.length < MAX_ACCOUNTS && (
              <OpenAccountButton
                count={list.length}
                onOpened={accounts.reload}
                variant="secondary"
              />
            )}
          </div>
        </section>

        <Card>
          <CardHeader title="Quick actions" />
          <div className="grid grid-cols-2 gap-2 p-4">
            {QUICK_ACTIONS.map((action) => (
              <Link
                key={action.to}
                to={action.to}
                className={`flex items-center gap-3 rounded-xl border px-3 py-3 text-sm font-medium no-underline transition-colors ${
                  action.amber
                    ? 'border-amber-400/40 bg-amber-50 text-ink hover:border-amber-500'
                    : 'border-line text-ink hover:border-brand-400 hover:bg-brand-50'
                }`}
              >
                <Icon name={action.icon} className="size-5 text-brand-600" />
                {action.label}
              </Link>
            ))}
          </div>
        </Card>
      </div>

      {frozen.length > 0 && (
        <div className="mt-4 rounded-xl border border-warning/20 bg-warning-50 px-4 py-3 text-sm text-warning">
          {frozen.length === 1 ? 'One account is' : `${frozen.length} accounts are`} frozen by
          NEXORA operations. Money cannot move in or out until it is reactivated.
        </div>
      )}

      <section className="mt-8">
        <h2 className="mb-3 text-sm font-semibold text-ink">Your accounts</h2>
        {accounts.loading && !list ? (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <Skeleton className="h-40 rounded-2xl" />
            <Skeleton className="h-40 rounded-2xl" />
          </div>
        ) : list?.length === 0 ? (
          <Card>
            <EmptyState
              title="You have no accounts yet"
              description="Open a savings account to get started. Your first account receives a simulated opening credit so you can try transfers."
              action={<OpenAccountButton count={0} onOpened={accounts.reload} />}
            />
          </Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {list?.map((a) => (
              <AccountCard key={a.id} account={a} />
            ))}
          </div>
        )}
      </section>

      {list?.length > 0 && (
        <Card className="mt-8">
          <CardHeader
            title="Recent activity"
            description="Latest movements across your accounts"
            actions={
              <Link to="/app/transactions" className="text-xs font-semibold text-brand-600">
                View all
              </Link>
            }
          />
          {recent.error ? (
            <div className="p-5">
              <ErrorBanner error={recent.error} />
            </div>
          ) : !recent.items ? (
            <LoadingBlock rows={4} />
          ) : recent.items.length === 0 ? (
            <EmptyState title="No activity yet" />
          ) : (
            <ul className="divide-y divide-line">
              {recent.items.map((entry) => (
                <li key={entry.id} className="flex items-center gap-4 px-5 py-3.5">
                  <div
                    className={`grid size-9 shrink-0 place-items-center rounded-full ${
                      entry.direction === 'credit'
                        ? 'bg-positive-50 text-positive'
                        : 'bg-canvas text-ink-muted'
                    }`}
                    aria-hidden="true"
                  >
                    {entry.direction === 'credit' ? '↓' : '↑'}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-ink">
                      {entry.counterparty?.name}{' '}
                      <span className="font-normal text-ink-muted">
                        · {entry.description || typeLabel(entry.type)}
                      </span>
                    </p>
                    <p className="text-xs text-ink-muted">
                      {formatDateTime(entry.postedAt)} ·{' '}
                      {groupAccountNumber(entry.account.accountNumber)}
                    </p>
                  </div>
                  <div className="text-right">
                    <Money paise={entry.amountPaise} direction={entry.direction} />
                    <div className="mt-0.5">
                      <Badge>{typeLabel(entry.type)}</Badge>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </>
  );
}
