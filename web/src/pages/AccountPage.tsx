import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { PASSWORD_RULE, PasswordField } from '../components/PasswordField';
import { Alert, Card, EmptyState, useToast } from '../components/ui';
import { useSession } from '../session';

/** Your own account: who the app thinks you are, what you can do, and your password. */
export function AccountPage() {
  const toast = useToast();
  const { person } = useSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!person) {
    return (
      <div className="page">
        <EmptyState title="Nobody has to sign in here" body="No app password is set, so there are no accounts." />
      </div>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.changePassword(current, next);
      setCurrent('');
      setNext('');
      toast('Your password has been changed.', 'ok');
    } catch (err) {
      const answered = err instanceof ApiError && !err.lost;
      setError(
        answered
          ? err.message
          : "The app didn't answer. Press the button again. If it then says your current password is wrong, the " +
              'change had gone through, and the new one is your password.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page page--narrow">
      <Card title={person.name} subtitle={person.email}>
        <p className="small" style={{ margin: 0 }}>
          {person.isAdmin ? (
            <>
              You're an <strong>Admin</strong>: you can do everything, including changing settings, deleting things and
              deciding who can use the app.
            </>
          ) : (
            <>
              You can look at everything, download it, check prices, upload lists and load our feeds. Settings and
              deleting are for <strong>Admins</strong>: ask one if you need something changed or removed.
            </>
          )}
        </p>
      </Card>

      <Card title="Change your password" subtitle="You stay signed in here, and are signed out everywhere else">
        <form className="login__form" onSubmit={submit}>
          {error && <Alert tone="danger">{error}</Alert>}
          <input type="email" autoComplete="username" value={person.email} readOnly hidden />
          <PasswordField
            id="current-password"
            label="Current password"
            kind="current-password"
            value={current}
            onChange={setCurrent}
          />
          <PasswordField
            id="new-password"
            label="New password"
            hint={PASSWORD_RULE}
            kind="new-password"
            value={next}
            onChange={setNext}
          />
          <div>
            <button type="submit" className="btn btn--primary" disabled={busy}>
              {busy && <span className="spinner" />}
              {busy ? 'Saving…' : 'Change password'}
            </button>
          </div>
        </form>
      </Card>
    </div>
  );
}
