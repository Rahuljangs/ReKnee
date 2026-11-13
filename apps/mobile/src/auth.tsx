import React, { useCallback, useMemo } from 'react';
import { Platform } from 'react-native';
import { ClerkProvider, useAuth, useClerk, useUser } from '@clerk/expo';
import { tokenCache } from '@clerk/expo/token-cache';
import { AccountAuthContext, anonymousAuth } from './authContext';
import { authConfiguration } from './authConfiguration';

const proxyUrl=process.env.EXPO_PUBLIC_CLERK_PROXY_URL?.trim();
const publishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
const authMode = process.env.EXPO_PUBLIC_AUTH_MODE ?? 'preview';
const configuration = authConfiguration(authMode,publishableKey);

function ClerkAccountBridge({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn, userId, sessionId, getToken } = useAuth();
  const { signOut } = useClerk();
  const { user } = useUser();
  const token = useCallback((forceRefresh = false) => getToken({ skipCache: forceRefresh }), [getToken]);
  const endSession = useCallback(async () => { if(sessionId)await signOut({sessionId}); }, [signOut,sessionId]);
  const value = useMemo(() => ({
    configured: true, ready: isLoaded, userId: isSignedIn ? userId : null,
    sessionId: isSignedIn ? sessionId : null,
    displayName: user?.firstName ?? user?.primaryEmailAddress?.emailAddress ?? null,
    getToken: token, signOut: endSession,
  }), [isLoaded, isSignedIn, userId, sessionId, user?.firstName, user?.primaryEmailAddress?.emailAddress, token, endSession]);
  return <AccountAuthContext.Provider value={value}>{children}</AccountAuthContext.Provider>;
}

export function AccountAuthProvider({ children }: { children: React.ReactNode }) {
  if (configuration.mode === 'preview') return <AccountAuthContext.Provider value={anonymousAuth}>{children}</AccountAuthContext.Provider>;
  if (configuration.mode === 'unavailable') return <AccountAuthContext.Provider value={{...anonymousAuth,configured:true,configurationError:configuration.error}}>{children}</AccountAuthContext.Provider>;
  return <ClerkProvider publishableKey={configuration.publishableKey} tokenCache={tokenCache} proxyUrl={Platform.OS==='web'?proxyUrl:undefined}>
    <ClerkAccountBridge>{children}</ClerkAccountBridge>
  </ClerkProvider>;
}
