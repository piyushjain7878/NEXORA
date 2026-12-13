// Saved payees (POST/GET/PATCH/DELETE /beneficiaries).
import { useState } from 'react';
import { useSession } from '../../auth/SessionProvider.jsx';
import { useApiResource, useMutation } from '../../auth/useApi.js';
import {
  Badge,
  Button,
  ButtonLink,
  Card,
  CardHeader,
  EmptyState,
  ErrorBanner,
  errorMessage,
  Field,
  LoadingBlock,
  Modal,
  PageHeader,
} from '../../components/ui.jsx';
import { jsonBody } from '../../lib/api.js';
import { firstInitial, formatDate } from '../../lib/format.js';

function AddBeneficiary({ onAdded }) {
  const { session } = useSession();
  const [form, setForm] = useState({ accountNumber: '', nickname: '' });
  const [save, { pending, error }, reset] = useMutation((body) =>
    session.authorized('/beneficiaries', jsonBody('POST', body)),
  );
  const digits = form.accountNumber.replace(/\s/g, '');
  const numberProblem =
    digits && !/^\d{12}$/.test(digits) ? 'Account numbers have exactly 12 digits' : undefined;

  async function submit(event) {
    event.preventDefault();
    if (numberProblem || !digits || !form.nickname.trim()) return;
    try {
      const { data } = await save({ accountNumber: digits, nickname: form.nickname.trim() });
      setForm({ accountNumber: '', nickname: '' });
      onAdded(data);
    } catch {
      // shown below
    }
  }

  const apiField = (name) => error?.fieldMessage?.(name);
  return (
    <Card>
      <CardHeader
        title="Add a payee"
        description="Ask the recipient for their 12-digit NEXORA account number."
      />
      <form
        onSubmit={submit}
        className="grid gap-4 p-5 sm:grid-cols-[1fr_1fr_auto] sm:items-start"
        noValidate
      >
        <Field label="Account number" error={numberProblem ?? apiField('accountNumber')}>
          {(props) => (
            <input
              {...props}
              inputMode="numeric"
              autoComplete="off"
              className="input font-mono"
              placeholder="1234 5678 9012"
              value={form.accountNumber}
              onChange={(e) => {
                reset();
                setForm({ ...form, accountNumber: e.target.value });
              }}
              maxLength={16}
            />
          )}
        </Field>
        <Field label="Nickname" error={apiField('nickname')}>
          {(props) => (
            <input
              {...props}
              className="input"
              placeholder="e.g. Rent, Priya"
              value={form.nickname}
              onChange={(e) => setForm({ ...form, nickname: e.target.value })}
              maxLength={50}
            />
          )}
        </Field>
        <div className="sm:pt-6">
          <Button
            type="submit"
            loading={pending}
            disabled={!digits || Boolean(numberProblem) || !form.nickname.trim()}
            className="w-full sm:w-auto"
          >
            Add payee
          </Button>
        </div>
        {error && !error.details && (
          <div className="sm:col-span-3">
            <ErrorBanner
              error={error}
              title={
                error.code === 'CONFLICT'
                  ? 'Already saved'
                  : error.status === 404
                    ? 'Account not found'
                    : 'Could not add the payee'
              }
            />
          </div>
        )}
      </form>
    </Card>
  );
}

function RenameDialog({ beneficiary, onClose, onDone }) {
  const { session } = useSession();
  const [nickname, setNickname] = useState(beneficiary.nickname);
  const [rename, { pending, error }] = useMutation(() =>
    session.authorized(
      `/beneficiaries/${beneficiary.id}`,
      jsonBody('PATCH', { nickname: nickname.trim() }),
    ),
  );
  return (
    <Modal
      title="Rename payee"
      onClose={onClose}
      busy={pending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button
            loading={pending}
            disabled={!nickname.trim() || nickname.trim() === beneficiary.nickname}
            onClick={() => rename().then(onDone, () => {})}
          >
            Save
          </Button>
        </>
      }
    >
      <Field
        label="Nickname"
        error={error && (error.fieldMessage('nickname') ?? errorMessage(error))}
      >
        {(props) => (
          <input
            {...props}
            className="input"
            value={nickname}
            maxLength={50}
            onChange={(e) => setNickname(e.target.value)}
          />
        )}
      </Field>
    </Modal>
  );
}

function DeleteDialog({ beneficiary, onClose, onDone }) {
  const { session } = useSession();
  const [remove, { pending, error }] = useMutation(() =>
    session.authorized(`/beneficiaries/${beneficiary.id}`, { method: 'DELETE' }),
  );
  return (
    <Modal
      title="Remove this payee?"
      description={`${beneficiary.nickname} (${beneficiary.accountNumberMasked}) will no longer appear in your transfer list. Past transactions are not affected.`}
      onClose={onClose}
      busy={pending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Keep
          </Button>
          <Button
            variant="danger"
            loading={pending}
            onClick={() => remove().then(onDone, () => {})}
          >
            Remove payee
          </Button>
        </>
      }
    >
      <ErrorBanner error={error} title="Could not remove the payee" />
    </Modal>
  );
}

export function BeneficiariesPage() {
  const payees = useApiResource('/beneficiaries');
  const [renaming, setRenaming] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [added, setAdded] = useState(null);
  const list = payees.data ?? [];

  return (
    <>
      <PageHeader
        eyebrow="Banking"
        title="Payees"
        description="People you pay regularly. Only you can see your saved payees."
      />
      <div className="space-y-6">
        <AddBeneficiary
          onAdded={(b) => {
            setAdded(b);
            payees.reload();
          }}
        />
        {added && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-positive/20 bg-positive-50 px-4 py-3 text-sm text-positive"
          >
            <span>
              Saved <strong>{added.nickname}</strong> — {added.payeeName},{' '}
              {added.accountNumberMasked}.
            </span>
            <ButtonLink to={`/app/transfer?beneficiary=${added.id}`} variant="amber">
              Pay now
            </ButtonLink>
          </div>
        )}
        <Card>
          <CardHeader title="Saved payees" description={`${list.length} saved`} />
          <ErrorBanner error={payees.error} onRetry={payees.reload} />
          {payees.loading && !payees.data ? (
            <LoadingBlock />
          ) : list.length === 0 ? (
            <EmptyState
              title="No payees yet"
              description="Add a payee above to send money to another NEXORA customer."
            />
          ) : (
            <ul className="divide-y divide-line">
              {list.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
                  <div className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-50 font-semibold text-brand-700">
                    {firstInitial(b.nickname)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-ink">{b.nickname}</p>
                    <p className="text-xs text-ink-muted">
                      {b.payeeName} · <span className="font-mono">{b.accountNumberMasked}</span> ·
                      added {formatDate(b.createdAt)}
                    </p>
                  </div>
                  {b.accountStatus !== 'active' && <Badge tone="warning">Unavailable</Badge>}
                  <div className="flex gap-2">
                    {b.accountStatus === 'active' && (
                      <ButtonLink
                        to={`/app/transfer?beneficiary=${b.id}`}
                        variant="amber"
                        className="px-3 py-1.5 text-xs"
                      >
                        Pay
                      </ButtonLink>
                    )}
                    <Button variant="secondary" size="sm" onClick={() => setRenaming(b)}>
                      Rename
                    </Button>
                    <Button variant="dangerOutline" size="sm" onClick={() => setDeleting(b)}>
                      Remove
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {renaming && (
        <RenameDialog
          beneficiary={renaming}
          onClose={() => setRenaming(null)}
          onDone={() => {
            setRenaming(null);
            payees.reload();
          }}
        />
      )}
      {deleting && (
        <DeleteDialog
          beneficiary={deleting}
          onClose={() => setDeleting(null)}
          onDone={() => {
            setDeleting(null);
            setAdded(null);
            payees.reload();
          }}
        />
      )}
    </>
  );
}
