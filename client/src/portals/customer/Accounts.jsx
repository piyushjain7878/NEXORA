// Accounts, account detail and statements (GET /accounts, /accounts/:id, /accounts/:id/transactions).
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useApiResource, useMutation } from '../../auth/useApi.js';
import { useSession } from '../../auth/SessionProvider.jsx';
import {
  accountStatusTone,
  Badge,
  Button,
  ButtonLink,
  Card,
  CardHeader,
  DetailList,
  EmptyState,
  ErrorBanner,
  LoadingBlock,
  Modal,
  Money,
  PageHeader,
  Pagination,
} from '../../components/ui.jsx';
import { jsonBody } from '../../lib/api.js';
import { formatDateTime, groupAccountNumber, typeLabel } from '../../lib/format.js';
import { formatPaise } from '../../lib/money.js';

export const MAX_ACCOUNTS = 3;
const STATEMENT_PAGE_SIZE = 10;

export function AccountCard({ account, compact }) {
  return (
    <Link
      to={`/app/accounts/${account.id}`}
      className="group block rounded-2xl border border-line bg-surface p-5 no-underline shadow-[0_1px_2px_rgba(11,18,32,0.04)] transition-all hover:-translate-y-0.5 hover:border-brand-400 hover:shadow-md"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
            {account.type} account
          </p>
          <p className="mt-1 font-mono text-sm text-ink">
            {groupAccountNumber(account.accountNumber)}
          </p>
        </div>
        <Badge tone={accountStatusTone(account.status)}>{account.status}</Badge>
      </div>
      <p className="mt-5 text-2xl font-semibold tracking-tight text-ink tabular-nums">
        {formatPaise(account.balancePaise)}
      </p>
      {!compact && (
        <p className="mt-1 text-xs text-ink-muted">
          Available {formatPaise(account.availableBalancePaise)}
        </p>
      )}
      <p className="mt-4 text-xs font-semibold text-brand-600 group-hover:underline">
        View statement →
      </p>
    </Link>
  );
}

/** "Open account" with its own pending/error state. */
export function OpenAccountButton({ count, onOpened, variant = 'primary' }) {
  const { session } = useSession();
  const [open, { pending, error }] = useMutation(() =>
    session.authorized('/accounts', jsonBody('POST', { type: 'savings' })),
  );
  const atLimit = count >= MAX_ACCOUNTS;
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant={variant}
        loading={pending}
        disabled={atLimit}
        title={atLimit ? `You can hold up to ${MAX_ACCOUNTS} accounts` : undefined}
        onClick={() => open().then(onOpened, () => {})}
      >
        {count === 0 ? 'Open your first account' : 'Open another account'}
      </Button>
      {error && <ErrorBanner error={error} title="Could not open the account" />}
    </div>
  );
}

export function AccountsPage() {
  const accounts = useApiResource('/accounts');
  const list = accounts.data ?? [];
  return (
    <>
      <PageHeader
        eyebrow="Banking"
        title="Accounts"
        description="Your NEXORA savings accounts. Balances come straight from the ledger."
        actions={
          accounts.data && <OpenAccountButton count={list.length} onOpened={accounts.reload} />
        }
      />
      <ErrorBanner error={accounts.error} onRetry={accounts.reload} />
      {accounts.loading && !accounts.data ? (
        <Card>
          <LoadingBlock label="Loading accounts" />
        </Card>
      ) : list.length === 0 && !accounts.error ? (
        <Card>
          <EmptyState
            title="No accounts yet"
            description="Open a savings account to start. Your first account receives a simulated opening credit."
          />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((account) => (
            <AccountCard key={account.id} account={account} />
          ))}
        </div>
      )}
      {list.length >= MAX_ACCOUNTS && (
        <p className="mt-4 text-xs text-ink-muted">
          You hold the maximum of {MAX_ACCOUNTS} accounts.
        </p>
      )}
    </>
  );
}

function directionLabel(entry) {
  return entry.direction === 'credit' ? 'Money in' : 'Money out';
}

export function StatementTable({ accountId, pageSize = STATEMENT_PAGE_SIZE, title = 'Statement' }) {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(null);
  const statement = useApiResource(
    accountId ? `/accounts/${accountId}/transactions?page=${page}&pageSize=${pageSize}` : null,
  );
  const rows = statement.data ?? [];

  return (
    <Card>
      <CardHeader
        title={title}
        description="Newest first. Select a line for details."
        actions={
          <Button variant="ghost" size="sm" onClick={statement.reload} disabled={statement.loading}>
            Refresh
          </Button>
        }
      />
      {statement.error && (
        <div className="p-5">
          <ErrorBanner error={statement.error} onRetry={statement.reload} />
        </div>
      )}
      {statement.loading && !statement.data ? (
        <LoadingBlock label="Loading statement" rows={5} />
      ) : rows.length === 0 && !statement.error ? (
        <EmptyState
          title="No transactions yet"
          description="Movements on this account appear here."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs font-semibold tracking-wide text-ink-muted uppercase">
                <th className="px-5 py-3">Date</th>
                <th className="px-5 py-3">Details</th>
                <th className="px-5 py-3">Type</th>
                <th className="px-5 py-3 text-right">Amount</th>
                <th className="px-5 py-3 text-right">Balance</th>
              </tr>
            </thead>
            <tbody className={statement.loading ? 'opacity-60' : ''}>
              {rows.map((entry) => (
                <tr
                  key={entry.id}
                  tabIndex={0}
                  onClick={() => setSelected(entry)}
                  onKeyDown={(e) => e.key === 'Enter' && setSelected(entry)}
                  className="cursor-pointer border-b border-line/70 transition-colors last:border-0 hover:bg-canvas focus:bg-canvas"
                >
                  <td className="px-5 py-3 whitespace-nowrap text-ink-muted">
                    {formatDateTime(entry.postedAt)}
                  </td>
                  <td className="px-5 py-3">
                    <p className="font-medium text-ink">{entry.counterparty?.name}</p>
                    <p className="text-xs text-ink-muted">
                      {entry.description || directionLabel(entry)}
                    </p>
                  </td>
                  <td className="px-5 py-3">
                    <Badge tone={entry.direction === 'credit' ? 'positive' : 'neutral'}>
                      {typeLabel(entry.type)}
                    </Badge>
                  </td>
                  <td className="px-5 py-3 text-right">
                    <Money paise={entry.amountPaise} direction={entry.direction} />
                  </td>
                  <td className="px-5 py-3 text-right text-ink-muted tabular-nums">
                    {formatPaise(entry.balanceAfterPaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination meta={statement.meta} onPage={setPage} disabled={statement.loading} />
      {selected && (
        <Modal
          title={`${typeLabel(selected.type)} · ${directionLabel(selected)}`}
          onClose={() => setSelected(null)}
          footer={
            <Button variant="secondary" onClick={() => setSelected(null)}>
              Close
            </Button>
          }
        >
          <p className="mb-4 text-3xl font-semibold tracking-tight">
            <Money paise={selected.amountPaise} direction={selected.direction} />
          </p>
          <DetailList
            items={[
              ['Reference', <span className="font-mono">{selected.reference}</span>],
              ['Posted', formatDateTime(selected.postedAt)],
              [
                selected.direction === 'credit' ? 'From' : 'To',
                `${selected.counterparty?.name ?? '—'}${
                  selected.counterparty?.accountNumberMasked
                    ? ` (${selected.counterparty.accountNumberMasked})`
                    : ''
                }`,
              ],
              ['Description', selected.description || '—'],
              ['Balance after', formatPaise(selected.balanceAfterPaise)],
              ['Currency', selected.currency],
            ]}
          />
        </Modal>
      )}
    </Card>
  );
}

export function AccountDetailPage() {
  const { accountId } = useParams();
  const account = useApiResource(`/accounts/${accountId}`);
  const a = account.data;

  if (account.error?.status === 404) {
    return (
      <Card>
        <EmptyState
          title="Account not found"
          description="It does not exist or does not belong to you."
          action={<ButtonLink to="/app/accounts">Back to accounts</ButtonLink>}
        />
      </Card>
    );
  }

  return (
    <>
      <PageHeader
        eyebrow={
          <Link to="/app/accounts" className="text-brand-600 no-underline">
            ← Accounts
          </Link>
        }
        title={a ? `Savings · ${groupAccountNumber(a.accountNumber)}` : 'Account'}
        actions={
          a?.status === 'active' && (
            <ButtonLink to={`/app/transfer?from=${a.id}`} variant="amber">
              Transfer from this account
            </ButtonLink>
          )
        }
      />
      <ErrorBanner error={account.error} onRetry={account.reload} />
      {a && (
        <div className="mb-6 grid gap-4 sm:grid-cols-3">
          <div className="rounded-2xl bg-navy-950 p-5 text-white sm:col-span-1">
            <p className="text-xs font-semibold tracking-wider text-navy-300 uppercase">
              Ledger balance
            </p>
            <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">
              {formatPaise(a.balancePaise)}
            </p>
          </div>
          <Card className="p-5">
            <p className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
              Available balance
            </p>
            <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
              {formatPaise(a.availableBalancePaise)}
            </p>
            <p className="mt-1 text-xs text-ink-muted">Ledger balance minus holds</p>
          </Card>
          <Card className="p-5">
            <p className="text-xs font-semibold tracking-wider text-ink-muted uppercase">Status</p>
            <div className="mt-2">
              <Badge tone={accountStatusTone(a.status)}>{a.status}</Badge>
            </div>
            <p className="mt-2 text-xs text-ink-muted">
              {a.status === 'frozen'
                ? 'Frozen by NEXORA operations: no money can move in or out.'
                : `Opened ${formatDateTime(a.createdAt)} · ${a.currency}`}
            </p>
          </Card>
        </div>
      )}
      <StatementTable key={accountId} accountId={accountId} />
    </>
  );
}

export function TransactionsPage() {
  const accounts = useApiResource('/accounts');
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const list = accounts.data ?? [];
  const selected = params.get('account') ?? list[0]?.id ?? null;

  return (
    <>
      <PageHeader
        eyebrow="Banking"
        title="Transaction history"
        description="Every ledger movement on your accounts, with the balance after each one."
        actions={
          list.length > 0 && (
            <label className="flex items-center gap-2 text-sm text-ink-muted">
              Account
              <select
                className="input w-auto py-2"
                value={selected ?? ''}
                onChange={(e) => setParams({ account: e.target.value })}
              >
                {list.map((a) => (
                  <option key={a.id} value={a.id}>
                    {groupAccountNumber(a.accountNumber)} · {formatPaise(a.balancePaise)}
                  </option>
                ))}
              </select>
            </label>
          )
        }
      />
      <ErrorBanner error={accounts.error} onRetry={accounts.reload} />
      {accounts.loading && !accounts.data ? (
        <Card>
          <LoadingBlock />
        </Card>
      ) : list.length === 0 ? (
        <Card>
          <EmptyState
            title="No accounts yet"
            description="Open an account to see its history here."
            action={<Button onClick={() => navigate('/app/accounts')}>Go to accounts</Button>}
          />
        </Card>
      ) : (
        <StatementTable key={selected} accountId={selected} title="Movements" />
      )}
    </>
  );
}
