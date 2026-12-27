import type { ReactNode } from 'react';

/** The page around everything shown to somebody who is not signed in. */
export function SignInFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="login">
      <div className="login__card">
        <div className="login__brand">
          <div className="sidebar__mark" aria-hidden>
            PM
          </div>
          <div>
            <div className="login__name">Competitor Price Monitor</div>
            <div className="muted small">Watches of Switzerland Group</div>
          </div>
        </div>
        <h1 className="login__title">{title}</h1>
        {children}
      </div>
    </main>
  );
}
