import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { useHostedAuth } from '@clerk/expo/hosted-auth';
import { useAccountAuth } from '../authContext';
import { Button } from './ui';
import { c, s } from '../theme';

export function AuthPanel() {
  const { ready } = useAccountAuth();
  const { startHostedAuth } = useHostedAuth();
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const open = async (mode: 'sign-in' | 'sign-up') => {
    setBusy(true); setError(null);
    try { await startHostedAuth({ mode }); }
    catch { setError('Sign-in could not finish. Please try again. Your saved records have not changed.'); }
    finally { setBusy(false); }
  };
  return <View style={{ gap: 14 }}>
    <Text style={s.muted}>Sign in to keep your conversations, routines and recovery journal together across your devices.</Text>
    <Button label={busy ? 'Opening secure sign-in…' : 'Sign in'} disabled={!ready || busy} onPress={() => void open('sign-in')} />
    <Button label="Create an account" variant="soft" disabled={!ready || busy} onPress={() => void open('sign-up')} />
    <Text style={{ fontSize: 11, lineHeight: 18, color: c.muted }}>A secure browser window opens for sign-in, then brings you back here.</Text>
    {error && <Text accessibilityRole="alert" style={{ color: c.red, lineHeight: 20 }}>{error}</Text>}
  </View>;
}
