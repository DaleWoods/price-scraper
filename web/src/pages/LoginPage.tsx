import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { PasswordField } from '../components/PasswordField';
import { SignInFrame } from '../components/SignInFrame';
import { Alert } from '../components/ui';

export function LoginPage({
  onSignedIn,
  onUseAppPassword,
}: {
  onSignedIn: () => Promise<void>;
  /** Given only when the app password would let a locked-out Admin back in. */
  onUseAppPassword?: () => void;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(email, password);
      await onSignedIn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The app did not answer. Try again in a moment.');
      setBusy(false);
    }
  };

  return (
    <SignInFrame title="Sign in">
      <form className="login__form" onSubmit={submit}>
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="field">
          <label className="label" htmlFor="email">
            Email address
          </label>
          <input
            id="email"
            className="input"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoFocus
            required
          />
        </div>
        <PasswordField id="password" label="Password" kind="current-password" value={password} onChange={setPassword} />
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy && <span className="spinner" />}
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p className="muted small">
        New here, or forgotten your password? Ask an Admin to send you a link. You choose your own password with it.
      </p>
      {onUseAppPassword && (
        <p className="small">
          <button type="button" className="text-button" onClick={onUseAppPassword}>
            I'm an Admin and I'm locked out
          </button>
        </p>
      )}
    </SignInFrame>
  );
}
