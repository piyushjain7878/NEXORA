import { Link } from 'react-router';
import { HealthStatus } from '../components/HealthStatus.jsx';
import { SimulationNotice } from '../components/SimulationNotice.jsx';
import { Wordmark } from '../components/Wordmark.jsx';

const ENTRY_POINTS = [
  {
    to: '/register',
    title: 'Open a customer profile',
    description: 'Register, open a savings account and try transfers, payees and statements.',
  },
  {
    to: '/login',
    title: 'Sign in',
    description: 'Customers reach their banking portal; staff reach the operations console.',
  },
];

export function Landing() {
  return (
    <div className="mx-auto flex min-h-screen max-w-5xl flex-col px-6 py-8">
      <header>
        <Wordmark />
      </header>

      <main className="flex flex-1 flex-col justify-center gap-10 py-16">
        <div className="max-w-2xl space-y-4">
          <h1 className="text-4xl font-semibold tracking-tight text-ink sm:text-5xl">
            Digital banking, engineered for correctness.
          </h1>
          <p className="text-lg text-ink-muted">
            A double-entry ledger, atomic transfers and auditable operations — a banking simulation
            built to demonstrate secure financial software design.
          </p>
        </div>

        <nav aria-label="Choose a workspace" className="grid gap-4 sm:grid-cols-2">
          {ENTRY_POINTS.map((entry) => (
            <Link
              key={entry.to}
              to={entry.to}
              className="group rounded-xl border border-line bg-surface p-6 no-underline transition-colors hover:border-brand-600"
            >
              <span className="block text-base font-semibold text-ink group-hover:text-brand-700">
                {entry.title} <span aria-hidden="true">→</span>
              </span>
              <span className="mt-1 block text-sm text-ink-muted">{entry.description}</span>
            </Link>
          ))}
        </nav>

        <section aria-labelledby="system-status-heading" className="space-y-2">
          <h2 id="system-status-heading" className="text-sm font-medium text-ink-muted">
            System status
          </h2>
          <HealthStatus />
        </section>
      </main>

      <footer className="border-t border-line pt-4">
        <SimulationNotice />
      </footer>
    </div>
  );
}
