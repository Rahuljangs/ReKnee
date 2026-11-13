import {getApps,initializeApp} from 'firebase/app';
import {getAuth,initializeAuth,getReactNativePersistence,type Auth} from 'firebase/auth';
import {authConfiguration} from './authConfiguration';
import {createAuthPersistence} from './authPersistence';
import {readValue,writeValue} from './storage';
export const firebaseConfiguration=authConfiguration(process.env.EXPO_PUBLIC_AUTH_MODE,{apiKey:process.env.EXPO_PUBLIC_FIREBASE_API_KEY,authDomain:process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,projectId:process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,appId:process.env.EXPO_PUBLIC_FIREBASE_APP_ID});
let instance:Auth|undefined;
export function firebaseAuth(){
  if(instance)return instance;
  if(firebaseConfiguration.mode!=='firebase')throw new Error('Firebase sign-in is not configured.');
  const app=getApps().find(app=>app.name==='reeknee')??initializeApp(firebaseConfiguration.config,'reeknee');
  const persistence=createAuthPersistence(key=>readValue<string>(key),(key,value)=>writeValue(key,value));
  try{instance=initializeAuth(app,{persistence:getReactNativePersistence(persistence)});}
  catch(error){if((error as {code?:string}).code!=='auth/already-initialized')throw error;instance=getAuth(app);}
  return instance;
}
