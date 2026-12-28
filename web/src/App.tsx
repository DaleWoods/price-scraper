import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { tokenFrom, troubleFrom, WELCOME, type Trouble } from './access';
import { api, appIsBack, onAccessChanged, onDoubt, type SessionInfo } from './api';
import { EmptyState, useToast } from './components/ui';
import { AccountPage } from './pages/AccountPage';
import { AlertsPage } from './pages/AlertsPage';
import { ComparisonPage } from './pages/ComparisonPage';
import { ChangesPage } from './pages/ChangesPage';
import { PositionPage } from './pages/PositionPage';
import { AdminPage } from './pages/AdminPage';
import { GuidePage } from './pages/GuidePage';
import { ImportPage } from './pages/ImportPage';
import { LoginPage } from './pages/LoginPage';
import { CheckPage } from './pages/CheckPage';
import { RunsPage } from './pages/RunsPage';
import { SetUpPage } from './pages/SetUpPage';
import { NoAppPasswordPage, TroubleBar, TroublePage } from './pages/TroublePage';
import { WelcomePage } from './pages/WelcomePage';
import { SessionProvider, useIsAdmin, useSession } from './session';

interface NavItem {
  to: string;
  label: string;
  icon: string;
  /** Shown only where the menu has room for it, or only where it has not. */
  only?: 'wide' | 'phone';
}

const ADMIN: NavItem = { to: '/admin', label: 'Admin', icon: '⚙️' };

/**
 * What the app is for. Everything else is folded under "More":
 * still there for whoever wants it, out of the way of everyone who does not.
 */
const NAV_ITEMS: NavItem[] = [
  { to: '/check', label: 'Check prices', icon: '🔎' },
  { to: '/comparison', label: 'All products', icon: '📊' },
  { to: '/report', label: 'What changed', icon: '📈' },
  { ...ADMIN, only: 'wide' },
];

const MORE_ITEMS: NavItem[] = [
  { to: '/position', label: 'Market position', icon: '🎯' },
  { to: '/alerts', label: 'Alerts', icon: '🔔' },
  { to: '/runs', label: 'Check history', icon: '🔄' },
  { to: '/import', label: 'Import feed', icon: '📥' },
  { ...ADMIN, only: 'phone' },
  { to: '/guide', label: 'User guide', icon: '📖' },
  // Beside "Sign out" at the top right, except on a phone.
  { to: '/account', label: 'Your account', icon: '👤', only: 'phone' },
];

const PAGE_META: Record<string, { eyebrow: string; title: string }> = {
  '/check': { eyebrow: 'Price check', title: 'Check prices' },
  '/comparison': { eyebrow: 'Price check', title: 'All products' },
  '/report': { eyebrow: 'Price check', title: 'What changed' },
  '/position': { eyebrow: 'More', title: 'Market position' },
  '/alerts': { eyebrow: 'More', title: 'Alerts' },
  '/runs': { eyebrow: 'More', title: 'Check history' },
  '/import': { eyebrow: 'More', title: 'Import product feed' },
  '/admin': { eyebrow: 'Settings', title: 'Admin' },
  '/account': { eyebrow: 'Settings', title: 'Your account' },
  '/guide': { eyebrow: 'Help', title: 'User guide' },
};

/** At this width the menu is a bar along the top, and "More" opens over the page (styles.css). */
const MENU_ON_TOP = '(max-width: 960px)';

function NavItemLink({ item, badge }: { item: NavItem; badge?: number }) {
  return (
    <NavLink
      to={item.to}
      className={({ isActive }) => `nav-link${isActive ? ' nav-link--active' : ''}${item.only ? ` nav-link--${item.only}` : ''}`}
    >
      <span className="nav-link__icon" aria-hidden>
        {item.icon}
      </span>
      {item.label}
      {badge != null && badge > 0 && <span className="nav-link__badge">{badge}</span>}
    </NavLink>
  );
}

/** How soon to see whether the app can be used again. */
const ASK_AGAIN_MS: Record<Trouble['kind'], number> = { starting: 2_000, app: 5_000, database: 10_000 };

/** Decides what whoever has opened the app sees: the app, or the way into it. */
export function App() {
  const location = useLocation();
  const toast = useToast();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  /** How many times an Admin has pressed "I'm locked out" since anybody was last signed in. */
  const [lockedOut, setLockedOut] = useState(0);
  /** The app password has just made somebody's account, and nobody is signed in here: its answer was lost on the way. */
  const [accountMade, setAccountMade] = useState(false);

  /** How many times it has been asked who is here, and the latest one while it has no answer yet. */
  const questions = useRef(0);
  const asking = useRef<Promise<void> | null>(null);
  /** How things stood when it was last asked. */
  const before = useRef({ away: false, appPasswordWorked: false });

  const loadSession = useCallback((): Promise<void> => {
    const question = ++questions.current;
    const asked = (async () => {
      const answer = await api.session().then(
        (found) => ({ found }),
        (why: unknown) => ({ why }),
      );
      // It has been asked again since, after signing in for one. That is the answer that counts.
      if (question !== questions.current) {
        await asking.current;
        return;
      }
      asking.current = null;
      if ('why' in answer) {
        before.current.away = true;
        setTrouble(troubleFrom(answer.why));
        return;
      }
      const { found } = answer;
      if (found.state === 'signed_in') setAccountMade(false);
      if (found.state === 'signed_out' && before.current.appPasswordWorked && !found.appPasswordWorks) {
        setAccountMade(true);
        setLockedOut(0);
      }
      setSession(found);
      setTrouble(null);
      appIsBack(before.current.away);
      before.current = { away: false, appPasswordWorked: found.appPasswordWorks };
    })();
    asking.current = asked;
    return asked;
  }, []);

  useEffect(() => {
    void loadSession();
  }, [loadSession]);

  // Signed out, removed or no longer an Admin: find out, and show what they may see now.
  useEffect(() => onAccessChanged(() => void loadSession()), [loadSession]);

  // Something a page asked for went unanswered. Only this can tell whether all of the app is away.
  useEffect(() => onDoubt(() => void (asking.current ?? loadSession())), [loadSession]);

  // There is nothing to press while the app is down, so it is asked again until it answers.
  useEffect(() => {
    if (!trouble) return;
    const timer = setTimeout(() => void loadSession(), ASK_AGAIN_MS[trouble.kind]);
    return () => clearTimeout(timer);
  }, [trouble, loadSession]);

  if (!session) {
    if (trouble) return <TroublePage trouble={trouble} />;
    return (
      <div className="page" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div className="row muted">
          <span className="spinner" /> Loading…
        </div>
      </div>
    );
  }

  const signedIn = async () => {
    await loadSession();
    setLockedOut(0);
  };

  const screen = () => {
    if (location.pathname === WELCOME) {
      return <WelcomePage token={tokenFrom(location.hash)} signedInAs={session.person} onSignedIn={loadSession} />;
    }
    switch (session.state) {
      case 'no_app_password':
        return <NoAppPasswordPage />;
      case 'set_up':
        return (
          <SetUpPage
            isFirst
            onSignedIn={async () => {
              await loadSession();
              toast("You're in. Add everybody else in Admin, under People.", 'ok');
            }}
          />
        );
      case 'signed_out':
        return lockedOut > 0 && session.appPasswordWorks ? (
          <SetUpPage isFirst={false} onSignedIn={signedIn} onCancel={() => setLockedOut(0)} />
        ) : (
          <LoginPage
            onSignedIn={signedIn}
            accountMade={accountMade}
            lockedOut={lockedOut > 0}
            notChangedYet={lockedOut > 1 && !trouble}
            onLockedOut={async () => {
              // The app password may have been changed since this page was opened.
              await loadSession();
              setLockedOut((times) => times + 1);
            }}
          />
        );
      default:
        return (
          <SessionProvider value={session}>
            <Frame onSignedOut={loadSession} />
          </SessionProvider>
        );
    }
  };

  // A page that is open stays as it is while the app is away: what is on it may still be wanted.
  return (
    <>
      {screen()}
      {trouble && <TroubleBar trouble={trouble} />}
    </>
  );
}

/** The app itself: the menu, the bar along the top, and the page that is open. */
function Frame({ onSignedOut }: { onSignedOut: () => Promise<void> }) {
  const location = useLocation();
  const toast = useToast();
  const { person } = useSession();
  const isAdmin = useIsAdmin();
  const [openAlertCount, setOpenAlertCount] = useState(0);

  const refreshOpenAlertCount = useCallback(async () => {
    try {
      const { total } = await api.alerts('open');
      setOpenAlertCount(total);
    } catch {
      // A failed badge refresh should never block the page.
    }
  }, []);

  useEffect(() => {
    void refreshOpenAlertCount();
  }, [location.pathname, refreshOpenAlertCount]);

  const signOut = async () => {
    try {
      await api.logout();
      await onSignedOut();
    } catch {
      toast('You could not be signed out just now. Try again in a moment.', 'error');
    }
  };

  /** Only what this person can use: Admin is left out of everybody else's menu. */
  const shown = (items: NavItem[]) =>
    items.filter((item) => (item.to !== ADMIN.to || isAdmin) && (item.to !== '/account' || person));

  const meta = PAGE_META[location.pathname] ?? { eyebrow: 'Monitor', title: 'Competitor Price Monitor' };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="sidebar__brand">
          <div className="sidebar__mark" aria-hidden>
            PM
          </div>
          <div>
            <div className="sidebar__title">Price Monitor</div>
            <div className="sidebar__subtitle">WOSG</div>
          </div>
        </div>

        <nav className="sidebar__main">
          {shown(NAV_ITEMS).map((item) => (
            <NavItemLink key={item.to} item={item} />
          ))}
        </nav>

        {/* A new one for each page, so that opening a page from it closes it again. */}
        <details
          key={location.pathname}
          className="sidebar__more"
          open={
            !window.matchMedia(MENU_ON_TOP).matches &&
            MORE_ITEMS.some((item) => item.to === location.pathname && item.only !== 'phone')
          }
        >
          <summary className="sidebar__section">More</summary>
          <nav>
            {shown(MORE_ITEMS).map((item) => (
              <NavItemLink
                key={item.to}
                item={item}
                badge={item.to === '/alerts' ? openAlertCount : undefined}
              />
            ))}
          </nav>
        </details>

        <div className="sidebar__footer">
          Competitor data is public pricing only.
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar__heading">
            <div className="topbar__eyebrow">{meta.eyebrow}</div>
            <h1 style={{ fontSize: 'var(--text-xl)' }}>{meta.title}</h1>
          </div>
          <div className="topbar__actions">
            {person && (
              <>
                <Link to="/account" className="topbar__who" title={`${person.name}: your account and password`}>
                  {person.name}
                </Link>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => void signOut()}>
                  Sign out
                </button>
              </>
            )}
          </div>
        </header>

        <Routes>
          <Route path="/" element={<Navigate to="/check" replace />} />
          <Route path="/check" element={<CheckPage />} />
          <Route path="/comparison" element={<ComparisonPage />} />
          <Route path="/report" element={<ChangesPage />} />
          <Route path="/position" element={<PositionPage />} />
          <Route path="/alerts" element={<AlertsPage onQueueChange={refreshOpenAlertCount} />} />
          {/* Nothing is matched by likeness any more, so nothing waits for review. */}
          <Route path="/review" element={<Navigate to="/check" replace />} />
          <Route path="/runs" element={<RunsPage />} />
          <Route path="/import" element={<ImportPage />} />
          {/* Competitors used to be its own page; it now lives on Admin. */}
          <Route path="/competitors" element={<Navigate to="/admin" replace />} />
          <Route path="/admin" element={isAdmin ? <AdminPage /> : <AdminsOnly />} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="/guide" element={<GuidePage />} />
          <Route path="*" element={<Navigate to="/check" replace />} />
        </Routes>
      </div>
    </div>
  );
}

function AdminsOnly() {
  return (
    <div className="page">
      <EmptyState
        title="This page is for Admins"
        body="It has the settings, and the list of who can use the app. Ask an Admin if you need something changed."
      />
    </div>
  );
}
