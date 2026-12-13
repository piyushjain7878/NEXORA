// Shared UI primitives. Small on purpose: every screen is built from these, so states (loading,
// empty, error, disabled) look and behave the same everywhere.
import { useEffect, useId, useRef } from 'react';
import { Link } from 'react-router';
import { formatPaise } from '../lib/money.js';

const BUTTON = {
  primary:
    'bg-brand-500 text-white shadow-sm hover:bg-brand-600 active:bg-brand-700 disabled:bg-brand-500/50',
  amber:
    'bg-amber-500 text-navy-950 shadow-sm hover:bg-amber-400 active:bg-amber-600 disabled:bg-amber-500/50',
  secondary:
    'border border-line-strong bg-surface text-ink hover:border-navy-300 hover:bg-canvas disabled:text-ink-muted',
  ghost: 'text-ink-muted hover:bg-canvas hover:text-ink',
  danger: 'bg-negative text-white shadow-sm hover:bg-negative/90 disabled:bg-negative/50',
  dangerOutline: 'border border-negative/30 text-negative hover:bg-negative-50',
};

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  className = '',
  children,
  disabled,
  type = 'button',
  ...props
}) {
  const sizing = size === 'sm' ? 'px-3 py-1.5 text-xs' : 'px-4 py-2.5 text-sm';
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors disabled:cursor-not-allowed ${sizing} ${BUTTON[variant]} ${className}`}
      {...props}
    >
      {loading && <Spinner className="size-4" />}
      {children}
    </button>
  );
}

export function ButtonLink({ to, variant = 'primary', className = '', children }) {
  return (
    <Link
      to={to}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold no-underline transition-colors ${BUTTON[variant]} ${className}`}
    >
      {children}
    </Link>
  );
}

export function Spinner({ className = 'size-5' }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path
        d="M22 12a10 10 0 0 0-10-10"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Card({ className = '', children, ...props }) {
  return (
    <section
      className={`rounded-2xl border border-line bg-surface shadow-[0_1px_2px_rgba(11,18,32,0.04)] ${className}`}
      {...props}
    >
      {children}
    </section>
  );
}

export function CardHeader({ title, description, actions }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
      <div>
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-ink-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function PageHeader({ eyebrow, title, description, actions }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        {eyebrow && (
          <p className="text-xs font-semibold tracking-wider text-brand-600 uppercase">{eyebrow}</p>
        )}
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-ink">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-sm text-ink-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Field({ label, error, hint, children, id }) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const describedBy = error ? `${fieldId}-error` : hint ? `${fieldId}-hint` : undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={fieldId} className="block text-sm font-medium text-ink">
        {label}
      </label>
      {children({
        id: fieldId,
        'aria-invalid': error ? 'true' : undefined,
        'aria-describedby': describedBy,
      })}
      {error ? (
        <p id={`${fieldId}-error`} className="text-xs font-medium text-negative">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${fieldId}-hint`} className="text-xs text-ink-muted">
            {hint}
          </p>
        )
      )}
    </div>
  );
}

const TONES = {
  neutral: 'bg-canvas text-ink-muted ring-line',
  positive: 'bg-positive-50 text-positive ring-positive/20',
  negative: 'bg-negative-50 text-negative ring-negative/20',
  warning: 'bg-warning-50 text-warning ring-warning/20',
  brand: 'bg-brand-50 text-brand-700 ring-brand-100',
  amber: 'bg-amber-50 text-amber-600 ring-amber-400/30',
};

export function Badge({ tone = 'neutral', children }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}

export const accountStatusTone = (status) =>
  status === 'active' ? 'positive' : status === 'frozen' ? 'warning' : 'neutral';

export function Money({ paise, direction, className = '' }) {
  const signed = direction === 'credit' ? paise : direction === 'debit' ? -paise : paise;
  const tone = direction === 'credit' ? 'text-positive' : direction === 'debit' ? 'text-ink' : '';
  return (
    <span className={`font-semibold whitespace-nowrap tabular-nums ${tone} ${className}`}>
      {formatPaise(signed, { signed: direction === 'credit' })}
    </span>
  );
}

export function Skeleton({ className = 'h-4 w-full' }) {
  return <span aria-hidden="true" className={`block animate-pulse rounded bg-line ${className}`} />;
}

export function LoadingBlock({ label = 'Loading…', rows = 3 }) {
  return (
    <div role="status" className="space-y-3 p-5">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}

export function EmptyState({ title, description, action }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <div className="mb-3 grid size-10 place-items-center rounded-full bg-brand-50 text-brand-600">
        <svg
          viewBox="0 0 24 24"
          className="size-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path d="M4 7h16M4 12h16M4 17h10" strokeLinecap="round" />
        </svg>
      </div>
      <p className="text-sm font-semibold text-ink">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-ink-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Human-readable text for an ApiError (or any error). */
export function errorMessage(error) {
  if (!error) return '';
  if (error.code === 'NETWORK_ERROR') {
    return 'Could not reach NEXORA. Check your connection and try again.';
  }
  if (error.code === 'RATE_LIMITED' && error.retryAfterSeconds) {
    const s = error.retryAfterSeconds;
    return `${error.message} Try again in ${s < 120 ? `${s} s` : `${Math.ceil(s / 60)} min`}.`;
  }
  return error.message || 'Something went wrong.';
}

export function ErrorBanner({ error, onRetry, title = 'Something went wrong' }) {
  if (!error) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-start gap-3 rounded-xl border border-negative/20 bg-negative-50 px-4 py-3 text-sm"
    >
      <div className="flex-1">
        <p className="font-semibold text-negative">{title}</p>
        <p className="mt-0.5 text-ink">{errorMessage(error)}</p>
        {error.requestId && (
          <p className="mt-1 font-mono text-[11px] text-ink-muted">Reference: {error.requestId}</p>
        )}
      </div>
      {onRetry && (
        <Button variant="secondary" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function Notice({ tone = 'brand', children }) {
  const styles = {
    brand: 'border-brand-100 bg-brand-50 text-brand-700',
    positive: 'border-positive/20 bg-positive-50 text-positive',
    warning: 'border-warning/20 bg-warning-50 text-warning',
  };
  return (
    <div role="status" className={`rounded-xl border px-4 py-3 text-sm ${styles[tone]}`}>
      {children}
    </div>
  );
}

export function Pagination({ meta, onPage, disabled }) {
  if (!meta || meta.totalPages <= 1) return null;
  return (
    <nav
      aria-label="Pagination"
      className="flex items-center justify-between gap-3 border-t border-line px-5 py-3 text-sm"
    >
      <span className="text-ink-muted">
        Page {meta.page} of {meta.totalPages} · {meta.totalItems} items
      </span>
      <div className="flex gap-2">
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled || meta.page <= 1}
          onClick={() => onPage(meta.page - 1)}
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled || meta.page >= meta.totalPages}
          onClick={() => onPage(meta.page + 1)}
        >
          Next
        </Button>
      </div>
    </nav>
  );
}

/** Accessible modal dialog: focus moves in, Escape closes (unless busy), background is inert. */
export function Modal({ title, description, onClose, busy = false, children, footer, wide }) {
  const panel = useRef(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement;
    const first = panel.current?.querySelector('input, select, textarea, button');
    first?.focus();
    function onKey(event) {
      if (event.key === 'Escape' && !busy) onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, [busy, onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6">
      <div
        className="absolute inset-0 bg-navy-950/60 backdrop-blur-[2px]"
        onClick={() => !busy && onClose()}
        aria-hidden="true"
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`relative w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'} max-h-[92vh] overflow-y-auto rounded-t-2xl bg-surface shadow-2xl sm:rounded-2xl`}
      >
        <div className="border-b border-line px-6 py-4">
          <h2 id={titleId} className="text-base font-semibold text-ink">
            {title}
          </h2>
          {description && <p className="mt-1 text-sm text-ink-muted">{description}</p>}
        </div>
        <div className="px-6 py-5">{children}</div>
        {footer && (
          <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-canvas/60 px-6 py-4">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function DetailList({ items }) {
  return (
    <dl className="divide-y divide-line text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="flex items-start justify-between gap-4 py-2.5">
          <dt className="text-ink-muted">{label}</dt>
          <dd className="text-right font-medium break-all text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
