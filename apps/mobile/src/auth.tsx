import React,{useEffect,useMemo,useRef,useState} from 'react';
import {onIdTokenChanged,signOut,type User} from 'firebase/auth';
import * as Crypto from 'expo-crypto';
import {AccountAuthContext,anonymousAuth} from './authContext';
import {firebaseAuth,firebaseConfiguration} from './firebaseClient';
function FirebaseAccountBridge({children}:{children:React.ReactNode}){
  const [ready,setReady]=useState(false),[user,setUser]=useState<User|null>(null),[sessionId,setSessionId]=useState<string|null>(null),[error,setError]=useState<string|null>(null),[authRevision,setAuthRevision]=useState(0);
  const live=useRef<{uid:string;signInTime?:string;sessionId:string}|null>(null);
  useEffect(()=>onIdTokenChanged(firebaseAuth(),next=>{
    if(next){if(live.current?.uid!==next.uid||live.current.signInTime!==next.metadata.lastSignInTime)live.current={uid:next.uid,signInTime:next.metadata.lastSignInTime,sessionId:Crypto.randomUUID()};}else live.current=null;
    setUser(next);setSessionId(live.current?.sessionId??null);setReady(true);setError(null);setAuthRevision(n=>n+1);
  },()=>{setReady(true);setError('Sign-in could not load. Check your connection and reopen the app.');}),[]);
  const signInTime=live.current?.signInTime;
  const value=useMemo(()=>({configured:true,ready,userId:user?.emailVerified?user.uid:null,sessionId:user?.emailVerified?sessionId:null,displayName:user?.displayName??null,email:user?.email??null,needsVerification:Boolean(user&&!user.emailVerified),configurationError:error,
    deletionIdentity:user&&sessionId?{userId:user.uid,sessionId}:null,
    getDeletionToken:async()=>{if(!user||!sessionId||live.current?.sessionId!==sessionId||firebaseAuth().currentUser?.uid!==user.uid||firebaseAuth().currentUser?.metadata.lastSignInTime!==signInTime)return null;const token=await user.getIdToken(true);return live.current?.sessionId===sessionId&&live.current.uid===user.uid&&firebaseAuth().currentUser?.uid===user.uid&&firebaseAuth().currentUser?.metadata.lastSignInTime===signInTime?token:null;},
    getToken:async(force=false)=>{if(!user?.emailVerified||!sessionId||live.current?.sessionId!==sessionId||firebaseAuth().currentUser?.uid!==user.uid||firebaseAuth().currentUser?.metadata.lastSignInTime!==signInTime)return null;const token=await user.getIdToken(force);return live.current?.sessionId===sessionId&&firebaseAuth().currentUser?.uid===user.uid&&firebaseAuth().currentUser?.metadata.lastSignInTime===signInTime?token:null;},
    signOut:async()=>{if(sessionId&&live.current?.sessionId===sessionId&&firebaseAuth().currentUser?.uid===user?.uid&&firebaseAuth().currentUser?.metadata.lastSignInTime===signInTime)await signOut(firebaseAuth());},
  }),[ready,user,sessionId,error,authRevision,signInTime]);
  return <AccountAuthContext.Provider value={value}>{children}</AccountAuthContext.Provider>;
}
export function AccountAuthProvider({children}:{children:React.ReactNode}){
  if(firebaseConfiguration.mode==='preview')return <AccountAuthContext.Provider value={anonymousAuth}>{children}</AccountAuthContext.Provider>;
  if(firebaseConfiguration.mode==='unavailable')return <AccountAuthContext.Provider value={{...anonymousAuth,configured:true,configurationError:firebaseConfiguration.error}}>{children}</AccountAuthContext.Provider>;
  return <FirebaseAccountBridge>{children}</FirebaseAccountBridge>;
}
