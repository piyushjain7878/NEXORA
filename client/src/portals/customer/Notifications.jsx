// In-app notifications (GET /notifications). The server stores facts; this page words them.
import { useCallback, useEffect, useRef } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useSession } from '../../auth/SessionProvider.jsx';
import { useApiResource, useMutation } from '../../auth/useApi.js';
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  LoadingBlock,
  PageHeader,
  Pagination,
} from '../../components/ui.jsx';
import { formatDateTime, parsePageParam } from '../../lib/format.js';
import { formatPaise } from '../../lib/money.js';

const POLL_MS = 30_000;
// Fired after this page marks notifications read, so the navigation badge updates at once.
const CHANGED = 'nexora:notifications-changed';
const announceChange = () => window.dispatchEvent(new Event(CHANGED));

/** Unread count for the navigation badge: on load, on route changes, and every 30 s while visible. */
export function useUnreadNotifications() {
  const { pathname } = useLocation();
  const prevPath = useRef(pathname);
  const { meta, reload } = useApiResource('/notifications?pageSize=1');
  useEffect(() => {
    if (prevPath.current !== pathname) {
      prevPath.current = pathname;
      reload();
    }
  }, [pathname, reload]);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, POLL_MS);
    window.addEventListener(CHANGED, reload);
    return () => {
      clearInterval(timer);
      window.removeEventListener(CHANGED, reload);
    };
  }, [reload]);
  return meta?.unreadCount ?? 0;
}

/** Title and detail line for one notification. */
export function describeNotification(n) {
  const amount = n.amountPaise === null ? '' : formatPaise(n.amountPaise);
  const account = n.accountNumberMasked ?? 'your account';
  const ref = n.reference ? ` · Ref ${n.reference}` : '';
  switch (n.type) {
    case 'transfer_sent':
      return {
        title: `You sent ${amount} to ${n.counterpartyName}`,
        detail: `From ${account}${ref}`,
        tone: 'out',
      };
    case 'transfer_received':
      return {
        title: `You received ${amount} from ${n.counterpartyName}`,
        detail: `To ${account}${ref}`,
        tone: 'in',
      };
    case 'own_transfer':
      return {
        title: `You moved ${amount} between your accounts`,
        detail: `From ${account}${ref}`,
        tone: 'neutral',
      };
    case 'deposit_received':
      return {
        title: `Deposit of ${amount} received`,
        detail: `To ${account} from ${n.counterpartyName}${ref}`,
        tone: 'in',
      };
    case 'transaction_reversed':
      return {
        title: `A transaction on ${account} was reversed`,
        detail: `${amount} returned to its source${ref}`,
        tone: 'warning',
      };
    case 'account_frozen':
      return {
        title: `Account ${account} was frozen`,
        detail: 'No money can move in or out until NEXORA operations unfreeze it.',
        tone: 'warning',
      };
    case 'account_unfrozen':
      return {
        title: `Account ${account} is active again`,
        detail: 'Transfers in and out are possible again.',
        tone: 'in',
      };
    default:
      return { title: 'Account update', detail: account, tone: 'neutral' };
  }
}

const DOT = {
  in: 'bg-positive',
  out: 'bg-brand-500',
  warning: 'bg-amber-500',
  neutral: 'bg-ink-muted',
};

export function NotificationsPage() {
  const { session } = useSession();
  const [params, setParams] = useSearchParams();
  const page = parsePageParam(params.get('page'));
  const unreadOnly = params.get('filter') === 'unread';
  const query = new URLSearchParams({
    page: String(page),
    pageSize: '15',
    ...(unreadOnly ? { unread: 'true' } : {}),
  });
  const list = useApiResource(`/notifications?${query}`);
  const items = list.data ?? [];
  const reload = list.reload;
  const [markAll, markAllState] = useMutation(() =>
    session.authorized('/notifications/read-all', { method: 'POST' }),
  );
  const refreshAll = useCallback(() => {
    reload();
    announceChange();
  }, [reload]);
  const markOne = useCallback(
    (id) =>
      session
        .authorized(`/notifications/${id}/read`, { method: 'POST' })
        .then(refreshAll, refreshAll),
    [session, refreshAll],
  );

  return (
    <>
      <PageHeader
        eyebrow="Banking"
        title="Notifications"
        description="Money in and out of your accounts, and changes made by NEXORA operations."
        actions={
          <Button
            variant="secondary"
            loading={markAllState.pending}
            disabled={!list.meta?.unreadCount}
            onClick={() => markAll().then(refreshAll, () => {})}
          >
            Mark all as read
          </Button>
        }
      />
      <ErrorBanner error={markAllState.error} />
      <Card>
        <CardHeader
          title={list.meta ? `${list.meta.unreadCount} unread` : 'Notifications'}
          actions={
            <div className="flex rounded-lg border border-line p-0.5 text-xs font-semibold">
              {[
                ['all', 'All'],
                ['unread', 'Unread'],
              ].map(([value, label]) => {
                const active = (value === 'unread') === unreadOnly;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setParams(value === 'unread' ? { filter: 'unread' } : {})}
                    className={`rounded-md px-3 py-1.5 ${active ? 'bg-navy-950 text-white' : 'text-ink-muted hover:text-ink'}`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          }
        />
        {list.error && (
          <div className="p-5">
            <ErrorBanner error={list.error} onRetry={reload} />
          </div>
        )}
        {list.loading && !list.data ? (
          <LoadingBlock rows={4} />
        ) : items.length === 0 ? (
          <EmptyState
            title={unreadOnly ? 'Nothing unread' : 'No notifications yet'}
            description="Transfers, deposits and account changes appear here."
          />
        ) : (
          <ul className={`divide-y divide-line ${list.loading ? 'opacity-60' : ''}`}>
            {items.map((n) => {
              const d = describeNotification(n);
              return (
                <li key={n.id} className={`flex gap-4 px-5 py-4 ${n.read ? '' : 'bg-brand-50/40'}`}>
                  <span
                    aria-hidden="true"
                    className={`mt-1.5 size-2.5 shrink-0 rounded-full ${n.read ? 'bg-line-strong' : DOT[d.tone]}`}
                  />
                  <div className="min-w-0 flex-1">
                    <p className={`text-sm ${n.read ? 'text-ink' : 'font-semibold text-ink'}`}>
                      {d.title}
                    </p>
                    <p className="mt-0.5 text-xs text-ink-muted">{d.detail}</p>
                    <p className="mt-1 text-xs text-ink-muted">{formatDateTime(n.createdAt)}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    {n.accountId && (
                      <Link
                        to={`/app/accounts/${n.accountId}`}
                        onClick={() => !n.read && markOne(n.id)}
                        className="text-xs font-semibold text-brand-600"
                      >
                        View account
                      </Link>
                    )}
                    {!n.read && (
                      <button
                        type="button"
                        onClick={() => markOne(n.id)}
                        className="text-xs font-semibold text-ink-muted hover:text-ink"
                      >
                        Mark as read
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <Pagination
          meta={list.meta}
          disabled={list.loading}
          onPage={(p) =>
            setParams({ ...(unreadOnly ? { filter: 'unread' } : {}), page: String(p) })
          }
        />
      </Card>
    </>
  );
}
