// Administrative operations console (/admin/*). Loaded as its own bundle, only for ADMIN sessions.
import { Link, Route, Routes } from 'react-router';
import { useApiResource } from '../../auth/useApi.js';
import { useSession } from '../../auth/SessionProvider.jsx';
import { AppShell } from '../../components/AppShell.jsx';
import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  LoadingBlock,
  PageHeader,
  Skeleton,
} from '../../components/ui.jsx';
import { NotFound } from '../../pages/NotFound.jsx';
import { SecuritySettingsPage } from '../../pages/SecuritySettings.jsx';
import { formatDateTime, typeLabel } from '../../lib/format.js';
import { formatPaise } from '../../lib/money.js';
import { CustomersPage } from './Customers.jsx';
import { RiskFlagsPage } from './RiskFlags.jsx';
import { ReconciliationPage, SecurityEventsPage } from './Oversight.jsx';
import { TransactionsMonitorPage } from './Transactions.jsx';

const NAV = [
  { to: '/admin', label: 'Overview', icon: 'home', end: true },
  { to: '/admin/customers', label: 'Customers', icon: 'customers' },
  { to: '/admin/transactions', label: 'Transactions', icon: 'transfer' },
  { to: '/admin/risk-flags', label: 'Risk flags', icon: 'flag' },
  { to: '/admin/reconciliation', label: 'Reconciliation', icon: 'ledger' },
  { to: '/admin/security-events', label: 'Security events', icon: 'events' },
  { to: '/admin/security', label: 'My security', icon: 'security' },
];

function Kpi({ label, value, hint, to, tone }) {
  return (
    <Link
      to={to}
      className="block rounded-2xl border border-line bg-surface p-5 no-underline transition-colors hover:border-brand-400"
    >
      <p className="text-xs font-semibold tracking-wider text-ink-muted uppercase">{label}</p>
      <div
        className={`mt-2 text-2xl font-semibold tracking-tight tabular-nums ${tone ?? 'text-ink'}`}
      >
        {value ?? <Skeleton className="h-8 w-20" />}
      </div>
      {hint && <p className="mt-1 text-xs text-ink-muted">{hint}</p>}
    </Link>
  );
}

function AdminOverview() {
  const { state } = useSession();
  // Every figure below is a live count from the API (meta.totalItems) or the reconciliation run.
  const customers = useApiResource('/admin/customers?pageSize=1');
  const txns = useApiResource('/admin/transactions?pageSize=6');
  const events = useApiResource('/admin/security-events?pageSize=6');
  const denied = useApiResource('/admin/security-events?type=authz_denied&pageSize=1');
  const reuse = useApiResource('/admin/security-events?type=refresh_token_reuse&pageSize=1');
  const recon = useApiResource('/admin/ledger/reconciliation');
  const risk = useApiResource('/admin/risk-flags?status=open&pageSize=1');
  const error = customers.error ?? txns.error ?? events.error ?? recon.error ?? risk.error;

  return (
    <>
      <PageHeader
        eyebrow="Operations console"
        title={`Welcome, ${state.user?.fullName?.split(' ')[0] ?? ''}`}
        description="Live view of customers, the ledger and security signals."
      />
      <ErrorBanner error={error} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
        <Kpi
          label="Customers"
          value={customers.meta?.totalItems}
          to="/admin/customers"
          hint="Registered customer profiles"
        />
        <Kpi
          label="Ledger journals"
          value={txns.meta?.totalItems}
          to="/admin/transactions"
          hint="Posted, immutable"
        />
        <Kpi
          label="Ledger"
          to="/admin/reconciliation"
          value={recon.data && (recon.data.balanced ? 'Balanced' : 'Check failed')}
          tone={recon.data && (recon.data.balanced ? 'text-positive' : 'text-negative')}
          hint={recon.data && `Σ balances ${formatPaise(recon.data.totalBalancePaise)}`}
        />
        <Kpi
          label="Open risk flags"
          value={risk.meta?.openCount}
          to="/admin/risk-flags"
          tone={risk.meta?.openCount ? 'text-amber-600' : undefined}
          hint="Transfers awaiting review"
        />
        <Kpi
          label="Security events"
          value={events.meta?.totalItems}
          to="/admin/security-events"
          hint={
            denied.meta && reuse.meta
              ? `${denied.meta.totalItems} denied · ${reuse.meta.totalItems} token reuse`
              : undefined
          }
        />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader
            title="Latest transactions"
            actions={
              <Link to="/admin/transactions" className="text-xs font-semibold text-brand-600">
                Monitor
              </Link>
            }
          />
          {!txns.data ? (
            <LoadingBlock rows={4} />
          ) : txns.data.length === 0 ? (
            <EmptyState title="No transactions yet" />
          ) : (
            <ul className="divide-y divide-line">
              {txns.data.map((t) => (
                <li key={t.id} className="flex items-center gap-3 px-5 py-3 text-sm">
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
                  <span className="min-w-0 flex-1 truncate text-ink">
                    {t.from?.ownerName} → {t.to?.ownerName}
                  </span>
                  <span className="font-semibold tabular-nums">{formatPaise(t.amountPaise)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader
            title="Latest security events"
            actions={
              <Link to="/admin/security-events" className="text-xs font-semibold text-brand-600">
                Audit log
              </Link>
            }
          />
          {!events.data ? (
            <LoadingBlock rows={4} />
          ) : (
            <ul className="divide-y divide-line">
              {events.data.map((e) => (
                <li key={e.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                  <span className="min-w-0 flex-1 truncate font-mono text-xs font-semibold">
                    {e.type}
                  </span>
                  <Badge
                    tone={
                      e.severity === 'high'
                        ? 'negative'
                        : e.severity === 'warning'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {e.outcome}
                  </Badge>
                  <span className="text-xs whitespace-nowrap text-ink-muted">
                    {formatDateTime(e.at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

export default function AdminPortal() {
  return (
    <Routes>
      <Route element={<AppShell label="Operations" items={NAV} />}>
        <Route index element={<AdminOverview />} />
        <Route path="customers" element={<CustomersPage />} />
        <Route path="transactions" element={<TransactionsMonitorPage />} />
        <Route path="risk-flags" element={<RiskFlagsPage />} />
        <Route path="reconciliation" element={<ReconciliationPage />} />
        <Route path="security-events" element={<SecurityEventsPage />} />
        <Route path="security" element={<SecuritySettingsPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
