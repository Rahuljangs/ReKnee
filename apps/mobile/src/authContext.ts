import { createContext, useContext } from 'react';

export interface AccountAuth {
  configured: boolean;
  ready: boolean;
  userId: string | null;
  sessionId: string | null;
  displayName: string | null;
  configurationError?: string | null;
  getToken: (forceRefresh?: boolean) => Promise<string | null>;
  signOut: () => Promise<void>;
}
export const anonymousAuth: AccountAuth = {
  configured: false, ready: true, userId: null, sessionId: null, displayName: null,
  getToken: async () => null, signOut: async () => {},
};
export const AccountAuthContext = createContext<AccountAuth>(anonymousAuth);
export const useAccountAuth = () => useContext(AccountAuthContext);
