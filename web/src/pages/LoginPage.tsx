import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { PasswordField } from '../components/PasswordField';
import { SignInFrame } from '../components/SignInFrame';
import { Alert } from '../components/ui';

export function LoginPage({
  onSignedIn,
  accountMade,
  lockedOut,
  notChangedYet,
  onLockedOut,
}: {
  onSignedIn: () => Promise<void>;
  /** The app password was used a moment ago, perhaps from here: the answer may have been lost on its way. */
  accountMade: boolean;
  /** An Admin has said they cannot get in, and the app password would not let them in as it is. */
  lockedOut: boolean;
  /** They have said so again, and it is still the one that has been used. */
  notChangedYet: boolean;
  onLockedOut: () => Promise<void>;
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
      setError(err instanceof ApiError ? err.message : "The app didn't answer. Try again in a moment.");
      setBusy(false);
    }
  };

  return (
    <SignInFrame title="Sign in">
      <form className="login__form" onSubmit={submit}>
        {accountMade && (
          <Alert tone="info" title="The app password has just been used">
            If that was you, it worked: sign in with the email address and the new password you typed.
          </Alert>
        )}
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
      <div className="login__steps">
        <button type="button" className="text-button" aria-expanded={lockedOut} onClick={() => void onLockedOut()}>
          I'm an Admin and I'm locked out
        </button>
        {lockedOut && (
          <>
            <p>If there's another Admin, ask them for a new link. If not, the app password lets you back in:</p>
            <ol>
              <li>
                In Render, open the app, go to its <strong>Environment</strong> page and press <strong>Edit</strong>.
              </li>
              <li>
                Change <strong>APP_PASSWORD</strong> to a new long password. It has to be a different one: each works
                once.
              </li>
              <li>
                Choose <strong>Save and deploy</strong>, and wait a few minutes for the app to restart.
              </li>
              <li>
                Come back here and press <strong>I'm an Admin and I'm locked out</strong> again.
              </li>
            </ol>
            {notChangedYet && (
              <p role="status">
                <strong>The app password hasn't changed yet.</strong> If you've just saved a new one, give the app a few
                minutes to restart.
              </p>
            )}
          </>
        )}
      </div>
    </SignInFrame>
  );
}
