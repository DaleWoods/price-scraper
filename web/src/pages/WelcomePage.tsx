import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, type Person } from '../api';
import { PASSWORD_RULE, PasswordField } from '../components/PasswordField';
import { SignInFrame } from '../components/SignInFrame';
import { Alert } from '../components/ui';

/** Where a one-time link leads: its owner chooses a password, and is in. */
export function WelcomePage({
  token,
  signedInAs,
  onSignedIn,
}: {
  token: string;
  /** Whoever is signed in on this browser already: usually the Admin, trying out a link they have just made. */
  signedInAs: Person | null;
  onSignedIn: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const [owner, setOwner] = useState<{ name: string; email: string; hasPassword: boolean } | null>(null);
  const [ended, setEnded] = useState(false);
  const [looks, setLooks] = useState(0);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    setOwner(null);
    setEnded(false);
    setError(null);
    api
      .whoseLink(token)
      .then((found) => current && setOwner(found))
      .catch((err) => {
        if (!current) return;
        if (err instanceof ApiError && err.status === 404) setEnded(true);
        else setError(err instanceof ApiError ? err.message : "The app didn't answer.");
      });
    return () => {
      current = false;
    };
  }, [token, looks]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.acceptLink(token, password);
      await onSignedIn();
      // Takes the link out of the address bar as well.
      navigate('/check', { replace: true });
    } catch (err) {
      const answered = err instanceof ApiError && !err.lost;
      if (answered && err.status === 404) setEnded(true);
      else setError(answered ? err.message : "The app didn't answer. Press the button again in a moment.");
      setBusy(false);
    }
  };

  const goToApp = () => navigate('/check', { replace: true });

  if (ended) {
    return (
      <SignInFrame title="This link doesn't work any more">
        <p className="small">
          Each link works once, and for seven days. A newer one also replaces it.{' '}
          <strong>If you've already chosen a password with it, sign in with that.</strong> If not, ask whoever sent it
          for another.
        </p>
        <button type="button" className="btn" onClick={goToApp}>
          {signedInAs ? 'Back to the app' : 'Go to sign in'}
        </button>
      </SignInFrame>
    );
  }

  if (!owner) {
    return (
      <SignInFrame title="Welcome">
        {error ? (
          <>
            <Alert tone="danger" title="Your link couldn't be looked up">
              {error}
            </Alert>
            <button type="button" className="btn" onClick={() => setLooks((count) => count + 1)}>
              Try again
            </button>
          </>
        ) : (
          <div className="row muted">
            <span className="spinner" /> Looking up your link…
          </div>
        )}
      </SignInFrame>
    );
  }

  const first = owner.name.split(' ')[0];
  const isSomebodyElse = signedInAs != null && signedInAs.email !== owner.email;
  return (
    <SignInFrame title={owner.hasPassword ? 'Choose a new password' : `Welcome, ${first}`}>
      {isSomebodyElse && (
        <Alert tone="warn" title={`This link is for ${owner.name}`}>
          You're signed in as {signedInAs.name}. Send them the link and don't use it yourself: it works once, and would
          sign you out.{' '}
          <button type="button" className="text-button" onClick={goToApp}>
            Back to the app
          </button>
        </Alert>
      )}
      <p className="muted small">
        {owner.hasPassword
          ? `For ${owner.name}'s account. The old password stops working as soon as you save a new one.`
          : "This is where we compare our prices with our competitors'. Choose a password and you're in."}
      </p>
      <form className="login__form" onSubmit={submit}>
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="field">
          <label className="label" htmlFor="email">
            You'll sign in as
          </label>
          <input id="email" className="input" type="email" autoComplete="username" value={owner.email} readOnly />
        </div>
        <PasswordField
          id="new-password"
          label="Choose a password"
          hint={PASSWORD_RULE}
          kind="new-password"
          value={password}
          onChange={setPassword}
          autoFocus={!isSomebodyElse}
        />
        <button type="submit" className="btn btn--primary" disabled={busy}>
          {busy && <span className="spinner" />}
          {busy ? 'Saving…' : 'Save and sign in'}
        </button>
      </form>
    </SignInFrame>
  );
}
