import type { Trouble } from '../access';
import { SignInFrame } from '../components/SignInFrame';

/**
 * Shown when there is no app to show. Anybody can see it, signed in or not, so
 * it says what is wrong and what to do, and nothing about where things are kept.
 */
export function TroublePage({ trouble }: { trouble: Trouble }) {
  if (trouble.kind === 'starting') {
    return (
      <SignInFrame title="Starting up">
        <div className="row muted">
          <span className="spinner" /> This takes a few seconds.
        </div>
      </SignInFrame>
    );
  }

  if (trouble.kind === 'app') {
    return (
      <SignInFrame title="Can't reach the app">
        <p className="small">
          {trouble.reason} It may be restarting after an update, or your internet connection may be down.
        </p>
        <TryingAgain />
      </SignInFrame>
    );
  }

  return (
    <SignInFrame title="The app can't reach its database">
      <p className="small">
        {trouble.reason} Nobody can use the app until this is put right. Please tell whoever looks after it.
      </p>
      <TryingAgain />
      <details className="login__steps">
        <summary>How to put it right</summary>
        <ol>
          <li>
            In Render, open the app's database. A free one stops working 30 days after it was made, and is deleted two
            weeks after that. If it's running, restart the app and wait a minute.
          </li>
          <li>
            If it has stopped or gone, make a new one: <strong>New</strong>, then <strong>Postgres</strong>, in the same
            region as the app. Render allows one free database at a time, so delete the old one first if it's still
            listed.
          </li>
          <li>
            On the new database's page, press <strong>Connect</strong> and copy the <strong>Internal Database URL</strong>.
          </li>
          <li>
            On the app's <strong>Environment</strong> page, press <strong>Edit</strong>, replace the value of{' '}
            <strong>DATABASE_URL</strong> with it, and choose <strong>Save and deploy</strong>.
          </li>
          <li>
            Come back here. The app sets itself up from empty, so accounts, prices and settings start again, and the
            first thing it asks is for you to make your account.
          </li>
        </ol>
      </details>
    </SignInFrame>
  );
}

/** A server with nobody on it yet and no app password: nobody could ever get in. */
export function NoAppPasswordPage() {
  return (
    <SignInFrame title="One setting is missing">
      <p className="small">
        Nobody has an account yet, and there is no app password to make the first one with. On the app's{' '}
        <strong>Environment</strong> page in Render, add <strong>APP_PASSWORD</strong> with a long password of your
        choice, and choose <strong>Save and deploy</strong>. Then refresh this page.
      </p>
    </SignInFrame>
  );
}

function TryingAgain() {
  return (
    <div className="row muted small">
      <span className="spinner" /> This page keeps trying, so there's no need to refresh it.
    </div>
  );
}
