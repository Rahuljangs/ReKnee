import React, { useState } from 'react';
import { View } from 'react-native';
import { SignIn, SignUp } from '@clerk/expo/web';
import { Button } from './ui';
import { c } from '../theme';

const appearance = {
  variables: { colorPrimary: c.teal, colorText: c.ink, colorBackground: c.paper, borderRadius: '12px', fontFamily: 'system-ui, sans-serif' },
  elements: { rootBox: { width: '100%' }, cardBox: { width: '100%', boxShadow: 'none' }, card: { padding: '16px 0', boxShadow: 'none', border: 'none' }, footerAction: { display: 'none' } },
};
export function AuthPanel() {
  const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in');
  return <View style={{ gap: 12, minWidth: 0, width: '100%' }}>
    {mode === 'sign-in'
      ? <SignIn routing="hash" appearance={appearance} forceRedirectUrl="/" />
      : <SignUp routing="hash" appearance={appearance} forceRedirectUrl="/" />}
    <Button label={mode === 'sign-in' ? 'New here? Create an account' : 'Already have an account? Sign in'} variant="ghost" onPress={() => setMode(mode === 'sign-in' ? 'sign-up' : 'sign-in')} />
  </View>;
}
