import { createContext, useContext } from 'react';
import { isAdmin } from './access';
import type { SessionInfo } from './api';

/** Who is using the app, for any page that shows something different to different people. */
const SessionContext = createContext<SessionInfo | null>(null);

export const SessionProvider = SessionContext.Provider;

export function useSession(): SessionInfo {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession is only for pages shown to somebody who is signed in');
  return session;
}

/** Whether to show settings and anything that deletes. */
export function useIsAdmin(): boolean {
  return isAdmin(useSession());
}
