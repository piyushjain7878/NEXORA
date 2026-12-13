// Transfer money (POST /transfers with an Idempotency-Key).
//
// Flow: form → review (a new Idempotency-Key is created for this attempt) → submit → receipt.
// * The submit button is disabled while the request runs, so a double click sends one request.
// * If the network fails and the outcome is unknown, "Retry" resends with the SAME key: the
//   server either replays the original result or performs the transfer once. It can never move
//   the money twice.
// * Editing the transfer after a refusal starts a new attempt with a new key.
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useSession } from '../../auth/SessionProvider.jsx';
import { useApiResource } from '../../auth/useApi.js';
import {
  Button,
  ButtonLink,
  Card,
  CardHeader,
  DetailList,
  EmptyState,
  ErrorBanner,
  errorMessage,
  Field,
  LoadingBlock,
  Modal,
  PageHeader,
} from '../../components/ui.jsx';
import { jsonBody } from '../../lib/api.js';
import { formatDateTime, groupAccountNumber, newIdempotencyKey } from '../../lib/format.js';
import { formatPaise, parseRupeesToPaise } from '../../lib/money.js';

export const MAX_TRANSFER_PAISE = 100_000_000;

const REFUSALS = {
  INSUFFICIENT_FUNDS: 'Insufficient balance',
  UNPROCESSABLE: 'Transfer not possible',
  NOT_FOUND: 'Account or payee not found',
  VALIDATION_ERROR: 'Check the transfer details',
  CONFLICT: 'This transfer is still being processed',
};

function Receipt({ result, onAnother }) {
  return (
    <Card className="mx-auto max-w-lg overflow-hidden">
      <div className="bg-navy-950 px-6 py-8 text-center text-white">
        <div
          className="mx-auto grid size-12 place-items-center rounded-full bg-positive text-xl"
          aria-hidden="true"
        >
          ✓
        </div>
        <p className="mt-4 text-sm text-navy-200">Transfer completed</p>
        <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums">
          {formatPaise(result.amountPaise)}
        </p>
        <p className="mt-1 text-sm text-navy-200">
          to {result.toAccount.name}
          {result.toAccount.accountNumberMasked && ` · ${result.toAccount.accountNumberMasked}`}
        </p>
      </div>
      <div className="px-6 py-4">
        <DetailList
          items={[
            ['Reference', <span className="font-mono">{result.reference}</span>],
            ['From', groupAccountNumber(result.fromAccount.accountNumber)],
            ['Balance after', formatPaise(result.balanceAfterPaise)],
            ['Note', result.note || '—'],
            ['Completed', formatDateTime(result.postedAt)],
          ]}
        />
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-canvas/60 px-6 py-4">
        <ButtonLink to={`/app/accounts/${result.fromAccount.id}`} variant="secondary">
          View statement
        </ButtonLink>
        <Button onClick={onAnother}>Make another transfer</Button>
      </div>
    </Card>
  );
}

export function TransferPage() {
  const { session } = useSession();
  const [params] = useSearchParams();
  const accounts = useApiResource('/accounts');
  const payees = useApiResource('/beneficiaries');

  const [form, setForm] = useState(() => ({
    from: params.get('from') ?? '',
    to: params.get('beneficiary') ? `b:${params.get('beneficiary')}` : '',
    amount: '',
    note: '',
  }));
  const [touched, setTouched] = useState(false);
  const [attempt, setAttempt] = useState(null); // { key, body } while reviewing
  const [submit, setSubmit] = useState({ pending: false, error: null, unknown: false });
  const [result, setResult] = useState(null);

  const active = useMemo(
    () => (accounts.data ?? []).filter((a) => a.status === 'active'),
    [accounts.data],
  );
  const fromAccount =
    active.find((a) => a.id === form.from) ?? (active.length === 1 ? active[0] : null);
  const ownTargets = active.filter((a) => a.id !== fromAccount?.id);
  const activePayees = (payees.data ?? []).filter((b) => b.accountStatus === 'active');

  const amount = parseRupeesToPaise(form.amount, { maxPaise: MAX_TRANSFER_PAISE });
  const exceeds = amount.ok && fromAccount && amount.paise > fromAccount.availableBalancePaise;
  const errors = {
    from: !fromAccount ? 'Choose the account to pay from' : undefined,
    to: !form.to ? 'Choose who to pay' : undefined,
    amount: !amount.ok
      ? amount.error
      : exceeds
        ? `This is more than the available balance of ${formatPaise(fromAccount.availableBalancePaise)}`
        : undefined,
    note: form.note.length > 140 ? 'At most 140 characters' : undefined,
  };
  const valid = !Object.values(errors).some(Boolean);

  function destinationLabel(value) {
    if (value.startsWith('b:')) {
      const b = activePayees.find((p) => `b:${p.id}` === value);
      return b ? `${b.nickname} — ${b.payeeName} (${b.accountNumberMasked})` : '—';
    }
    const a = ownTargets.find((x) => `a:${x.id}` === value);
    return a ? `Your account ${groupAccountNumber(a.accountNumber)}` : '—';
  }

  function review(event) {
    event.preventDefault();
    setTouched(true);
    if (!valid) return;
    const body = { fromAccountId: fromAccount.id, amountPaise: amount.paise };
    if (form.to.startsWith('b:')) body.beneficiaryId = form.to.slice(2);
    else body.toAccountId = form.to.slice(2);
    if (form.note.trim()) body.note = form.note.trim();
    setSubmit({ pending: false, error: null, unknown: false });
    setAttempt({ key: newIdempotencyKey(), body, to: destinationLabel(form.to) });
  }

  async function confirm() {
    if (!attempt || submit.pending) return;
    setSubmit({ pending: true, error: null, unknown: false });
    try {
      const { data } = await session.authorized(
        '/transfers',
        jsonBody('POST', attempt.body, { 'Idempotency-Key': attempt.key }),
      );
      setResult(data);
      setAttempt(null);
      setSubmit({ pending: false, error: null, unknown: false });
      accounts.reload();
    } catch (error) {
      const unknown = error.code === 'NETWORK_ERROR' || error.status >= 500 || error.status === 0;
      setSubmit({ pending: false, error, unknown });
      if (error.code === 'INSUFFICIENT_FUNDS') accounts.reload();
    }
  }

  function another() {
    setResult(null);
    setTouched(false);
    setForm((f) => ({ ...f, amount: '', note: '' }));
  }

  if (result) {
    return (
      <>
        <PageHeader eyebrow="Payments" title="Transfer money" />
        <Receipt result={result} onAnother={another} />
      </>
    );
  }

  const loading = (accounts.loading && !accounts.data) || (payees.loading && !payees.data);
  return (
    <>
      <PageHeader
        eyebrow="Payments"
        title="Transfer money"
        description="Instant transfers between NEXORA accounts. You will review every transfer before it is sent."
      />
      <ErrorBanner
        error={accounts.error ?? payees.error}
        onRetry={() => (accounts.reload(), payees.reload())}
      />
      {loading ? (
        <Card>
          <LoadingBlock rows={4} />
        </Card>
      ) : active.length === 0 ? (
        <Card>
          <EmptyState
            title="No account available to pay from"
            description="Open an account, or contact NEXORA operations if your account is frozen."
            action={<ButtonLink to="/app/accounts">Go to accounts</ButtonLink>}
          />
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <Card>
            <CardHeader title="Transfer details" />
            <form onSubmit={review} className="space-y-5 p-5" noValidate>
              <Field label="From" error={touched ? errors.from : undefined}>
                {(props) => (
                  <select
                    {...props}
                    className="input"
                    value={fromAccount?.id ?? ''}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        from: e.target.value,
                        to: form.to.startsWith('a:') ? '' : form.to,
                      })
                    }
                  >
                    <option value="" disabled>
                      Select an account
                    </option>
                    {active.map((a) => (
                      <option key={a.id} value={a.id}>
                        {groupAccountNumber(a.accountNumber)} · available{' '}
                        {formatPaise(a.availableBalancePaise)}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field
                label="To"
                error={touched ? errors.to : undefined}
                hint={
                  activePayees.length === 0 && ownTargets.length === 0 ? (
                    <>
                      No payees yet.{' '}
                      <Link to="/app/beneficiaries" className="font-semibold text-brand-600">
                        Add a payee
                      </Link>
                    </>
                  ) : undefined
                }
              >
                {(props) => (
                  <select
                    {...props}
                    className="input"
                    value={form.to}
                    onChange={(e) => setForm({ ...form, to: e.target.value })}
                  >
                    <option value="" disabled>
                      Select a payee or one of your accounts
                    </option>
                    {activePayees.length > 0 && (
                      <optgroup label="Saved payees">
                        {activePayees.map((b) => (
                          <option key={b.id} value={`b:${b.id}`}>
                            {b.nickname} — {b.payeeName} ({b.accountNumberMasked})
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {ownTargets.length > 0 && (
                      <optgroup label="Your accounts">
                        {ownTargets.map((a) => (
                          <option key={a.id} value={`a:${a.id}`}>
                            {groupAccountNumber(a.accountNumber)}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                )}
              </Field>
              <Field
                label="Amount (₹)"
                error={touched || form.amount ? errors.amount : undefined}
                hint="Up to two decimal places. Maximum ₹10,00,000 per transfer."
              >
                {(props) => (
                  <div className="relative">
                    <span className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center text-sm text-ink-muted">
                      ₹
                    </span>
                    <input
                      {...props}
                      inputMode="decimal"
                      autoComplete="off"
                      className="input pl-7 text-base font-semibold tabular-nums"
                      placeholder="0.00"
                      value={form.amount}
                      onChange={(e) => setForm({ ...form, amount: e.target.value })}
                    />
                  </div>
                )}
              </Field>
              <Field
                label="Note (optional)"
                error={errors.note}
                hint="Visible to you and the payee."
              >
                {(props) => (
                  <input
                    {...props}
                    className="input"
                    maxLength={140}
                    value={form.note}
                    onChange={(e) => setForm({ ...form, note: e.target.value })}
                  />
                )}
              </Field>
              <Button type="submit" variant="amber" className="w-full sm:w-auto">
                Review transfer
              </Button>
            </form>
          </Card>
          <aside className="space-y-4">
            {fromAccount && (
              <Card className="p-5">
                <p className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                  Available to send
                </p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {formatPaise(fromAccount.availableBalancePaise)}
                </p>
                <p className="mt-1 font-mono text-xs text-ink-muted">
                  {groupAccountNumber(fromAccount.accountNumber)}
                </p>
              </Card>
            )}
            <div className="rounded-2xl border border-line bg-surface p-5 text-xs leading-relaxed text-ink-muted">
              Each transfer is posted as one balanced double-entry journal. It either completes in
              full or not at all, and a retried request can never send the money twice.
            </div>
          </aside>
        </div>
      )}

      {attempt && (
        <Modal
          title="Review transfer"
          description="Check the details. Transfers complete immediately."
          onClose={() => setAttempt(null)}
          busy={submit.pending}
          footer={
            <>
              <Button
                variant="secondary"
                onClick={() => setAttempt(null)}
                disabled={submit.pending}
              >
                {submit.error && !submit.unknown ? 'Edit transfer' : 'Cancel'}
              </Button>
              {(!submit.error || submit.unknown) && (
                <Button variant="amber" loading={submit.pending} onClick={confirm}>
                  {submit.unknown
                    ? 'Retry safely'
                    : `Send ${formatPaise(attempt.body.amountPaise)}`}
                </Button>
              )}
            </>
          }
        >
          <p className="mb-4 text-3xl font-semibold tracking-tight tabular-nums">
            {formatPaise(attempt.body.amountPaise)}
          </p>
          <DetailList
            items={[
              ['From', groupAccountNumber(fromAccount?.accountNumber)],
              ['To', attempt.to],
              ['Note', attempt.body.note ?? '—'],
            ]}
          />
          {submit.error && (
            <div className="mt-4">
              {submit.unknown ? (
                <div
                  role="alert"
                  className="rounded-xl border border-warning/20 bg-warning-50 px-4 py-3 text-sm text-warning"
                >
                  <p className="font-semibold">We could not confirm the result</p>
                  <p className="mt-1 text-ink">
                    {errorMessage(submit.error)} Retrying is safe: this attempt has a unique key, so
                    the money moves at most once.
                  </p>
                </div>
              ) : (
                <ErrorBanner
                  error={submit.error}
                  title={REFUSALS[submit.error.code] ?? 'Transfer failed'}
                />
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
