import React,{useState} from 'react';
import {Text,TextInput,View} from 'react-native';
import {createUserWithEmailAndPassword,reload,sendEmailVerification,sendPasswordResetEmail,signInWithEmailAndPassword} from 'firebase/auth';
import {firebaseAuth} from '../firebaseClient';
import {googleEnabled,appleSignInEnabled,signInGoogle,signInApple} from '../socialAuth';
import {useAccountAuth} from '../authContext';
import {authenticationMessage} from '../authErrors';
import {GoogleAuthButton} from './GoogleAuthButton';
import {UnverifiedAccountDelete} from './UnverifiedAccountDelete';
import {PolicyLinks} from './PolicyLinks';
import {Button} from './ui';
import {c,s} from '../theme';
export function AuthPanel(){
  const auth=useAccountAuth();
  const [mode,setMode]=useState<'sign-in'|'sign-up'>('sign-in'),[email,setEmail]=useState(''),[password,setPassword]=useState('');
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState<string|null>(null);
  const attempt=async(work:()=>Promise<unknown>)=>{setBusy(true);setNotice('');setError(null);try{await work();}catch(e){setError(authenticationMessage(e));}finally{setBusy(false);}};
  const submit=async()=>{if(mode==='sign-up'){const result=await createUserWithEmailAndPassword(firebaseAuth(),email.trim(),password);await sendEmailVerification(result.user);setNotice('Check your inbox for a verification link.');}else await signInWithEmailAndPassword(firebaseAuth(),email.trim(),password);setPassword('');};
  if(auth.needsVerification)return <View style={{gap:16}}><Text style={s.body}>Check your email</Text><Text style={s.muted}>Open the verification link sent to {auth.email}. Your recovery space opens after your email is verified.</Text><Button label="I’ve verified my email" disabled={busy} onPress={()=>void attempt(async()=>{const user=firebaseAuth().currentUser;if(!user)return;await reload(user);await user.getIdToken(true);if(!user.emailVerified)setNotice('Your email is not verified yet. Open the link in your inbox, then try again.');})}/><Button label="Resend verification email" variant="soft" disabled={busy} onPress={()=>void attempt(async()=>{const user=firebaseAuth().currentUser;if(user){await sendEmailVerification(user);setNotice('Verification email sent. Check your inbox and spam folder.');}})}/><Button label="Use a different account" variant="ghost" disabled={busy} onPress={()=>void attempt(auth.signOut)}/><UnverifiedAccountDelete key={auth.deletionIdentity?`${auth.deletionIdentity.userId}:${auth.deletionIdentity.sessionId}`:'none'}/>{!!notice&&<Text style={s.muted}>{notice}</Text>}{error&&<Text accessibilityRole="alert" style={{color:c.red,lineHeight:20}}>{error}</Text>}<PolicyLinks/></View>;
  return <View style={{gap:15}}>
    <Text style={s.label}>PRIVATE PREVIEW</Text>
    <Text style={s.muted}>Keep your conversations, routines and journal together across your devices.</Text>
    {googleEnabled&&<GoogleAuthButton disabled={busy||!auth.ready} onPress={()=>void attempt(signInGoogle)}/>}
    {appleSignInEnabled&&<Button label="Continue with Apple" variant="soft" icon="logo-apple" disabled={busy||!auth.ready} onPress={()=>void attempt(signInApple)}/>}
    {(googleEnabled||appleSignInEnabled)&&<Text style={{textAlign:'center',fontSize:11,color:c.muted}}>or use your email</Text>}
    <View style={{gap:7}}><Text style={s.muted}>Email address</Text><TextInput accessibilityLabel="Email address" value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="emailAddress" autoComplete="email" placeholder="you@example.com" placeholderTextColor={c.muted} style={s.input}/></View>
    <View style={{gap:7}}><Text style={s.muted}>Password</Text><TextInput accessibilityLabel="Password" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} textContentType={mode==='sign-up'?'newPassword':'password'} autoComplete={mode==='sign-up'?'new-password':'current-password'} placeholder={mode==='sign-up'?'At least 8 characters':'Your password'} placeholderTextColor={c.muted} style={s.input} onSubmitEditing={()=>{if(!busy&&email.trim()&&password.length>=(mode==='sign-up'?8:1))void attempt(submit);}}/></View>
    <Button label={busy?'One moment…':mode==='sign-in'?'Sign in':'Create my account'} disabled={busy||!auth.ready||!email.trim()||password.length<(mode==='sign-up'?8:1)} onPress={()=>void attempt(submit)}/>
    <Button label={mode==='sign-in'?'New here? Create an account':'Already have an account? Sign in'} variant="ghost" disabled={busy} onPress={()=>{setMode(mode==='sign-in'?'sign-up':'sign-in');setError(null);setNotice('');}}/>
    {mode==='sign-in'&&<Button label="Forgot password?" variant="ghost" small disabled={busy||!email.trim()} onPress={()=>void attempt(async()=>{await sendPasswordResetEmail(firebaseAuth(),email.trim());setNotice('If this address has an account, you’ll receive a password reset email.');})}/>}
    {!!notice&&<Text accessibilityLiveRegion="polite" style={s.muted}>{notice}</Text>}{error&&<Text accessibilityRole="alert" style={{color:c.red,lineHeight:20}}>{error}</Text>}
  <PolicyLinks/></View>;
}
