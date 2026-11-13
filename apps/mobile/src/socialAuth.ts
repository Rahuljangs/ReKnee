import {Platform} from 'react-native';
import {GoogleSignin,isSuccessResponse} from '@react-native-google-signin/google-signin';
import {GoogleAuthProvider,OAuthProvider,signInWithCredential} from 'firebase/auth';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import {firebaseAuth} from './firebaseClient';
const appleEnabled=process.env.EXPO_PUBLIC_APPLE_SIGN_IN_ENABLED==='true';
const webClientId=process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
export const googleEnabled=Boolean(webClientId)&&(Platform.OS!=='ios'||appleEnabled);
export const appleSignInEnabled=Platform.OS==='ios'&&appleEnabled;
let configured=false;
export async function signInGoogle(){
  if(!googleEnabled)throw new Error('Google sign-in is not configured for this build. Use your email instead.');
  if(!configured){GoogleSignin.configure({webClientId,iosClientId:process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID});configured=true;}
  if(Platform.OS==='android')await GoogleSignin.hasPlayServices({showPlayServicesUpdateDialog:true});
  const result=await GoogleSignin.signIn();if(!isSuccessResponse(result))return;
  if(!result.data.idToken)throw new Error('Google sign-in did not return an identity token.');
  await signInWithCredential(firebaseAuth(),GoogleAuthProvider.credential(result.data.idToken));
}
export async function signInApple(){
  if(!appleSignInEnabled||!await AppleAuthentication.isAvailableAsync())throw new Error('Apple sign-in is unavailable on this device.');
  const rawNonce=Crypto.randomUUID()+Crypto.randomUUID(),nonce=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,rawNonce);
  const credential=await AppleAuthentication.signInAsync({requestedScopes:[AppleAuthentication.AppleAuthenticationScope.EMAIL,AppleAuthentication.AppleAuthenticationScope.FULL_NAME],nonce});
  if(!credential.identityToken)throw new Error('Apple sign-in did not return an identity token.');
  await signInWithCredential(firebaseAuth(),new OAuthProvider('apple.com').credential({idToken:credential.identityToken,rawNonce}));
}
