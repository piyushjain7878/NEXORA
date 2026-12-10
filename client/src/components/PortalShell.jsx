import { Outlet } from 'react-router';
import { SimulationNotice } from './SimulationNotice.jsx';
import { Wordmark } from './Wordmark.jsx';

/**
 * Shared frame for both workspaces. Each portal passes its own label and accent, so customers and
 * staff can always tell which workspace they are in.
 */
export function PortalShell({ label, accentClass }) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className={`border-b border-line bg-surface ${accentClass}`}>
        <div className="mx-auto flex h-16 max-w-7xl items-center px-6">
          <Wordmark suffix={label} />
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl flex-1 px-6 py-10">
        <Outlet />
      </main>
      <footer className="mx-auto w-full max-w-7xl px-6 pb-6">
        <SimulationNotice />
      </footer>
    </div>
  );
}

/** Empty state for a workspace whose screens arrive in a later batch. */
export function ComingSoon({ title, description }) {
  return (
    <section className="rounded-xl border border-dashed border-line bg-surface p-10 text-center">
      <h1 className="text-xl font-semibold text-ink">{title}</h1>
      <p className="mx-auto mt-2 max-w-md text-sm text-ink-muted">{description}</p>
    </section>
  );
}
