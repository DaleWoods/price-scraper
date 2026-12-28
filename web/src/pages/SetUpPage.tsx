import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { PASSWORD_RULE, PasswordField } from '../components/PasswordField';
import { SignInFrame } from '../components/SignInFrame';
import { Alert } from '../components/ui';

/**
 * Making the first Admin, or letting one who is locked out back in. Both take
 * the app password, which only whoever looks after the hosting can see.
 */
export function SetUpPage({
  isFirst,
  onSignedIn,
  onCancel,
}: {
  isFirst: boolean;
  onSignedIn: () => Promise<void>;
  onCancel?: () => void;
}) {
  const [form, setForm] = useState({ appPassword: '', name: '', email: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (value: string) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.setUp(form);
      await onSignedIn();
    } catch (err) {
      // If it was done after all, the page for signing in takes the place of this one.
      const answered = err instanceof ApiError && !err.lost;
      setError(answered ? err.message : "The app didn't answer. Press the button again in a moment.");
      setBusy(false);
    }
  };

  return (
    <SignInFrame title={isFirst ? 'Make the first account' : 'Get back in'}>
      <p className="muted small">
        {isFirst
          ? 'Nobody has an account yet. This one is yours: it makes you an Admin, and you can then add everybody else.'
          : 'The app password has been changed, so it works once more. Give the email address you used before and that account gets this new password.'}
      </p>
      <form className="login__form" onSubmit={submit}>
        {error && <Alert tone="danger">{error}</Alert>}
        <PasswordField
          id="app-password"
          label="App password"
          hint={
            isFirst
              ? "The shared password from before people had their own. It's APP_PASSWORD, on the app's Environment page in Render."
              : "The new one. It's APP_PASSWORD, on the app's Environment page in Render."
          }
          kind="off"
          value={form.appPassword}
          onChange={set('appPassword')}
          autoFocus
        />
        <div className="field">
          <label className="label" htmlFor="name">
            Your name
          </label>
          <input
            id="name"
            className="input"
            autoComplete="name"
            maxLength={80}
            value={form.name}
            onChange={(event) => set('name')(event.target.value)}
            required
          />
        </div>
        <div className="field">
          <label className="label" htmlFor="email">
            Your email address
          </label>
          <input
            id="email"
            className="input"
            type="email"
            autoComplete="username"
            value={form.email}
            onChange={(event) => set('email')(event.target.value)}
            required
          />
        </div>
        <PasswordField
          id="new-password"
          label="Choose a password of your own"
          hint={PASSWORD_RULE}
          kind="new-password"
          value={form.password}
          onChange={set('password')}
        />
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy && <span className="spinner" />}
          {busy ? 'One moment…' : isFirst ? 'Make my account' : 'Let me in'}
        </button>
      </form>
      <p className="muted small">
        The app password works once. After this, everybody signs in with their own email address and password.
      </p>
      {onCancel && (
        <p className="small">
          <button type="button" className="text-button" onClick={onCancel}>
            Back to signing in
          </button>
        </p>
      )}
    </SignInFrame>
  );
}
