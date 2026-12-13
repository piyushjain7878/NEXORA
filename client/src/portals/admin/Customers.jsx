// Customers and their accounts (GET /admin/customers), with freeze/unfreeze and simulated
// deposits (step-up protected; deposits are idempotent).
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useSession } from '../../auth/SessionProvider.jsx';
import { useApiResource } from '../../auth/useApi.js';
import {
  accountStatusTone,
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
import { firstInitial, formatDate, groupAccountNumber, parsePageParam } from '../../lib/format.js';
import { formatPaise, parseRupeesToPaise, sumPaise } from '../../lib/money.js';
import { StepUpDialog } from './StepUpDialog.jsx';

const MAX_DEPOSIT_PAISE = 100_000_000;

function StatusDialog({ account, customer, onClose, onDone }) {
  const { session } = useSession();
  const target = account.status === 'active' ? 'frozen' : 'active';
  return (
    <StepUpDialog
      title={target === 'frozen' ? 'Freeze account' : 'Unfreeze account'}
      description={`${customer.fullName} · ${groupAccountNumber(account.accountNumber)}. ${
        target === 'frozen'
          ? 'No money can move in or out of a frozen account.'
          : 'The account will accept transfers again.'
      }`}
      confirmLabel={target === 'frozen' ? 'Freeze account' : 'Unfreeze account'}
      variant={target === 'frozen' ? 'danger' : 'primary'}
      onClose={onClose}
      onDone={() =>
        onDone(`Account ${groupAccountNumber(account.accountNumber)} is now ${target}.`)
      }
      perform={() =>
        session.authorized(
          `/admin/accounts/${account.id}/status`,
          jsonBody('PATCH', { status: target }),
        )
      }
    />
  );
}

function DepositDialog({ account, customer, onClose, onDone }) {
  const { session } = useSession();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const parsed = parseRupeesToPaise(amount, { maxPaise: MAX_DEPOSIT_PAISE });
  return (
    <StepUpDialog
      title="Simulated deposit"
      description={`Credit ${customer.fullName} · ${groupAccountNumber(account.accountNumber)} from the NEXORA funding account. Recorded as a balanced journal and audited.`}
      confirmLabel={parsed.ok ? `Deposit ${formatPaise(parsed.paise)}` : 'Deposit'}
      variant="amber"
      canSubmit={parsed.ok && account.status === 'active'}
      onClose={onClose}
      onDone={({ data }) =>
        onDone(`Deposited ${formatPaise(data.amountPaise)} (reference ${data.reference}).`)
      }
      perform={({ keyFor }) => {
        const body = { amountPaise: parsed.paise, ...(note.trim() ? { note: note.trim() } : {}) };
        return session.authorized(
          `/admin/accounts/${account.id}/deposits`,
          jsonBody('POST', body, { 'Idempotency-Key': keyFor(JSON.stringify(body)) }),
        );
      }}
    >
      {account.status !== 'active' && (
        <Notice tone="warning">This account is frozen. Unfreeze it before depositing.</Notice>
      )}
      <Field label="Amount (₹)" error={amount ? (parsed.ok ? undefined : parsed.error) : undefined}>
        {(props) => (
          <input
            {...props}
            inputMode="decimal"
            className="input tabular-nums"
            placeholder="0.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        )}
      </Field>
      <Field label="Note (optional)">
        {(props) => (
          <input
            {...props}
            className="input"
            maxLength={140}
            placeholder="e.g. Branch cash deposit"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Field>
    </StepUpDialog>
  );
}

function CustomerRow({ customer, onAction }) {
  const [open, setOpen] = useState(false);
  const total = sumPaise(customer.accounts.map((a) => a.balancePaise));
  return (
    <li className="px-5 py-4">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full flex-wrap items-center gap-4 text-left"
      >
        <div className="grid size-10 shrink-0 place-items-center rounded-full bg-navy-950 text-sm font-semibold text-white">
          {firstInitial(customer.fullName)}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">{customer.fullName}</p>
          <p className="truncate text-xs text-ink-muted">
            {customer.email} · joined {formatDate(customer.createdAt)}
          </p>
        </div>
        <div className="text-right">
          <p className="text-sm font-semibold tabular-nums">{formatPaise(total)}</p>
          <p className="text-xs text-ink-muted">
            {customer.accounts.length} account{customer.accounts.length === 1 ? '' : 's'}
          </p>
        </div>
        <Badge tone={customer.status === 'active' ? 'positive' : 'negative'}>
          {customer.status}
        </Badge>
        <span
          aria-hidden="true"
          className={`text-ink-muted transition-transform ${open ? 'rotate-90' : ''}`}
        >
          ›
        </span>
      </button>
      {open && (
        <div className="mt-4 overflow-x-auto rounded-xl border border-line">
          {customer.accounts.length === 0 ? (
            <p className="px-4 py-3 text-sm text-ink-muted">No accounts opened yet.</p>
          ) : (
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="bg-canvas text-left text-xs font-semibold text-ink-muted uppercase">
                  <th className="px-4 py-2">Account</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2 text-right">Balance</th>
                  <th className="px-4 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {customer.accounts.map((a) => (
                  <tr key={a.id} className="border-t border-line">
                    <td className="px-4 py-2.5 font-mono">{groupAccountNumber(a.accountNumber)}</td>
                    <td className="px-4 py-2.5">
                      <Badge tone={accountStatusTone(a.status)}>{a.status}</Badge>
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                      {formatPaise(a.balancePaise)}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex justify-end gap-2">
                        <Link
                          to={`/admin/transactions?accountId=${a.id}`}
                          className="rounded-lg px-2 py-1.5 text-xs font-semibold text-brand-600 hover:bg-brand-50"
                        >
                          Transactions
                        </Link>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onAction('deposit', a, customer)}
                        >
                          Deposit
                        </Button>
                        <Button
                          size="sm"
                          variant={a.status === 'active' ? 'dangerOutline' : 'secondary'}
                          onClick={() => onAction('status', a, customer)}
                        >
                          {a.status === 'active' ? 'Freeze' : 'Unfreeze'}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </li>
  );
}

export function CustomersPage() {
  const [params, setParams] = useSearchParams();
  const page = parsePageParam(params.get('page'));
  const q = params.get('q') ?? '';
  const [searchState, setSearchState] = useState({ q, value: q });
  const search = searchState.q === q ? searchState.value : q;
  const [action, setAction] = useState(null);
  const [notice, setNotice] = useState(null);
  const query = new URLSearchParams({ page: String(page), pageSize: '10', ...(q ? { q } : {}) });
  const customers = useApiResource(`/admin/customers?${query}`);
  const list = customers.data ?? [];

  function done(message) {
    setAction(null);
    setNotice(message);
    customers.reload();
  }

  return (
    <>
      <PageHeader
        eyebrow="Operations"
        title="Customers"
        description="Registered customers, their accounts and live ledger balances."
      />
      <Card>
        <CardHeader
          title={
            customers.meta
              ? `${customers.meta.totalItems} customer${customers.meta.totalItems === 1 ? '' : 's'}`
              : 'Customers'
          }
          actions={
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setParams(search.trim() ? { q: search.trim() } : {});
              }}
            >
              <input
                className="input w-56 py-2"
                placeholder="Email starts with…"
                aria-label="Search by email"
                value={search}
                onChange={(e) => setSearchState({ q, value: e.target.value })}
              />
              <Button type="submit" variant="secondary" size="sm">
                Search
              </Button>
            </form>
          }
        />
        {notice && (
          <div className="px-5 pt-4">
            <Notice tone="positive">{notice}</Notice>
          </div>
        )}
        {customers.error && (
          <div className="p-5">
            <ErrorBanner error={customers.error} onRetry={customers.reload} />
          </div>
        )}
        {customers.loading && !customers.data ? (
          <LoadingBlock rows={5} />
        ) : list.length === 0 ? (
          <EmptyState
            title={q ? 'No customers match' : 'No customers yet'}
            description={
              q ? 'Try a different email prefix.' : 'Customers appear here once they register.'
            }
          />
        ) : (
          <ul className={`divide-y divide-line ${customers.loading ? 'opacity-60' : ''}`}>
            {list.map((c) => (
              <CustomerRow
                key={c.id}
                customer={c}
                onAction={(kind, account, customer) => setAction({ kind, account, customer })}
              />
            ))}
          </ul>
        )}
        <Pagination
          meta={customers.meta}
          disabled={customers.loading}
          onPage={(p) => setParams({ ...(q ? { q } : {}), page: String(p) })}
        />
      </Card>
      {action?.kind === 'status' && (
        <StatusDialog {...action} onClose={() => setAction(null)} onDone={done} />
      )}
      {action?.kind === 'deposit' && (
        <DepositDialog {...action} onClose={() => setAction(null)} onDone={done} />
      )}
    </>
  );
}
