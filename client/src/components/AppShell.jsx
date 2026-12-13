// Workspace frame: navy sidebar on desktop, top bar with a slide-in menu on small screens.
import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useSession } from '../auth/SessionProvider.jsx';
import { firstInitial } from '../lib/format.js';
import { SimulationNotice } from './SimulationNotice.jsx';
import { Button } from './ui.jsx';
import { Wordmark } from './Wordmark.jsx';

const ICONS = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  accounts: 'M3 7h18v12H3zM3 11h18M7 15h4',
  transfer: 'M4 8h14l-4-4M20 16H6l4 4',
  payees: 'M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM4 21a8 8 0 0 1 16 0',
  history: 'M12 8v4l3 2M21 12a9 9 0 1 1-3-6.7M21 4v4h-4',
  security: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  customers:
    'M17 20a5 5 0 0 0-10 0M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM20 20a4 4 0 0 0-3-3.9M4 20a4 4 0 0 1 3-3.9',
  ledger: 'M5 4h14v16H5zM9 8h6M9 12h6M9 16h3',
  events:
    'M12 9v4M12 17h.01M10.3 3.9L2 18a2 2 0 0 0 1.7 3h16.6A2 2 0 0 0 22 18L13.7 3.9a2 2 0 0 0-3.4 0z',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4',
  flag: 'M5 21V4M5 4h11l-2 4 2 4H5',
};

export function Icon({ name, className = 'size-5' }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

function Nav({ items, onNavigate }) {
  return (
    <nav aria-label="Main" className="space-y-1">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          onClick={onNavigate}
          className={({ isActive }) =>
            `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium no-underline transition-colors ${
              isActive
                ? 'bg-navy-700 text-white shadow-[inset_3px_0_0_var(--color-brand-400)]'
                : 'text-navy-200 hover:bg-navy-800 hover:text-white'
            }`
          }
        >
          <Icon name={item.icon} />
          <span className="flex-1">{item.label}</span>
          {item.badge > 0 && (
            <span
              className="min-w-5 rounded-full bg-amber-500 px-1.5 text-center text-xs leading-5 font-semibold text-navy-950 tabular-nums"
              aria-label={`${item.badge} unread`}
            >
              {item.badge > 99 ? '99+' : item.badge}
            </span>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

function UserPanel() {
  const { state, session } = useSession();
  const [busy, setBusy] = useState(false);
  const user = state.user;
  async function signOut() {
    setBusy(true);
    try {
      await session.logout();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="border-t border-navy-700 pt-4">
      <div className="flex items-center gap-3 px-1">
        <div className="grid size-9 shrink-0 place-items-center rounded-full bg-navy-700 text-sm font-semibold text-white">
          {firstInitial(user?.fullName)}
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-white">{user?.fullName}</p>
          <p className="truncate text-xs text-navy-300">{user?.email}</p>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => session.lock()}
          className="rounded-lg border border-navy-600 px-3 py-2 text-xs font-semibold text-navy-200 transition-colors hover:bg-navy-800 hover:text-white"
        >
          Lock
        </button>
        <button
          type="button"
          onClick={signOut}
          disabled={busy}
          className="rounded-lg border border-navy-600 px-3 py-2 text-xs font-semibold text-navy-200 transition-colors hover:bg-navy-800 hover:text-white disabled:opacity-60"
        >
          Sign out
        </button>
      </div>
    </div>
  );
}

export function AppShell({ label, items }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const close = () => setOpen(false);
  const alerts = items.reduce((sum, item) => sum + (item.badge ?? 0), 0);

  const sidebar = (
    <div className="flex h-full flex-col gap-8 bg-navy-950 px-4 py-6">
      <div className="px-2 [&_a]:text-white [&_span]:text-navy-300">
        <Wordmark suffix={label} />
      </div>
      <div className="flex-1">
        <Nav items={items} onNavigate={close} />
      </div>
      <UserPanel />
    </div>
  );

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[260px_1fr]">
      <aside className="sticky top-0 hidden h-screen lg:block">{sidebar}</aside>

      <header className="sticky top-0 z-30 flex h-14 items-center justify-between bg-navy-950 px-4 lg:hidden">
        <div className="[&_a]:text-white [&_span]:text-navy-300">
          <Wordmark suffix={label} />
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="text-white hover:bg-navy-800 hover:text-white"
          aria-expanded={open}
          aria-controls="mobile-nav"
          onClick={() => setOpen(true)}
        >
          Menu
          {alerts > 0 && (
            <span
              className="ml-1.5 inline-block size-2 rounded-full bg-amber-500"
              aria-label={`${alerts} unread`}
            />
          )}
        </Button>
      </header>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" id="mobile-nav">
          <div className="absolute inset-0 bg-navy-950/60" onClick={close} aria-hidden="true" />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw]">{sidebar}</div>
        </div>
      )}

      <div className="flex min-w-0 flex-col">
        <main
          key={location.pathname}
          className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-8 sm:py-8"
        >
          <Outlet />
        </main>
        <footer className="mx-auto w-full max-w-6xl px-4 pb-6 sm:px-8">
          <SimulationNotice />
        </footer>
      </div>
    </div>
  );
}
