import {getApps,initializeApp} from 'firebase/app';
import {getAuth,type Auth} from 'firebase/auth';
import {authConfiguration} from './authConfiguration';
export const firebaseConfiguration=authConfiguration(process.env.EXPO_PUBLIC_AUTH_MODE,{apiKey:process.env.EXPO_PUBLIC_FIREBASE_API_KEY,authDomain:process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,projectId:process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,appId:process.env.EXPO_PUBLIC_FIREBASE_APP_ID});
let instance:Auth|undefined;
export function firebaseAuth(){
  if(instance)return instance;
  if(firebaseConfiguration.mode!=='firebase')throw new Error('Firebase sign-in is not configured.');
  const app=getApps().find(app=>app.name==='reeknee')??initializeApp(firebaseConfiguration.config,'reeknee');
  instance=getAuth(app);return instance;
}
