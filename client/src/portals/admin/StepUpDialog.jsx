// Protected staff actions: confirm the password (POST /auth/step-up, single-use grant), then run
// the action immediately. Money-moving actions also carry an Idempotency-Key per attempt.
import { useRef, useState } from 'react';
import { useSession } from '../../auth/SessionProvider.jsx';
import { Button, ErrorBanner, Field, Modal } from '../../components/ui.jsx';
import { newIdempotencyKey } from '../../lib/format.js';

/**
 * One Idempotency-Key per attempt. The same key is reused only to retry an attempt whose outcome
 * is unknown (network failure) with identical input; any definite outcome or changed input gets a
 * fresh key.
 */
export function useAttemptKey() {
  const current = useRef(null);
  return {
    keyFor(fingerprint) {
      if (!current.current || current.current.fingerprint !== fingerprint) {
        current.current = { fingerprint, key: newIdempotencyKey() };
      }
      return current.current.key;
    },
    finish() {
      current.current = null;
    },
  };
}

const outcomeUnknown = (error) =>
  error?.code === 'NETWORK_ERROR' || error?.status === 0 || error?.status >= 500;

/**
 * @param {object} props
 * @param {(ctx: { keyFor: (fp: string) => string }) => Promise<unknown>} props.perform
 */
export function StepUpDialog({
  title,
  description,
  confirmLabel,
  variant = 'primary',
  canSubmit = true,
  perform,
  onDone,
  onClose,
  children,
}) {
  const { session } = useSession();
  const attempt = useAttemptKey();
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);

  async function submit(event) {
    event.preventDefault();
    if (pending || !password || !canSubmit) return;
    setPending(true);
    setError(null);
    try {
      await session.stepUp(password);
    } catch (err) {
      setError(
        err.code === 'INVALID_CREDENTIALS'
          ? (err.withMessage?.('Password is not correct. Repeated failures end your session.') ?? {
              ...err,
              message: 'Password is not correct. Repeated failures end your session.',
            })
          : err,
      );
      setPending(false);
      return;
    }
    try {
      const result = await perform({ keyFor: attempt.keyFor });
      attempt.finish();
      onDone(result);
    } catch (err) {
      if (!outcomeUnknown(err)) attempt.finish();
      const retryNote =
        'The result is unknown; submitting again is safe and will not repeat the operation.';
      setError(
        outcomeUnknown(err)
          ? (err.withMessage?.(`${err.message} ${retryNote}`) ?? {
              ...err,
              message: `${err.message} ${retryNote}`,
            })
          : err,
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal title={title} description={description} onClose={onClose} busy={pending}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {children}
        <Field label="Your password" hint="Required for this action. Valid once, for 5 minutes.">
          {(props) => (
            <input
              {...props}
              type="password"
              autoComplete="current-password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
        </Field>
        <ErrorBanner error={error} title="Action not completed" />
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant={variant}
            loading={pending}
            disabled={!password || !canSubmit}
          >
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
