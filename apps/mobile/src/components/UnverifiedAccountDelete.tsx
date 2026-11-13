import React,{useRef,useState} from 'react';
import {Text,View} from 'react-native';
import {firebaseAuth} from '../firebaseClient';
import {useAccountAuth} from '../authContext';
import {apiBase,useStore} from '../state';
import {deletionIdentityKey,finishAccountDeletion,mayDeleteAccount} from '../accountDeletion';
import {Button,Field} from './ui';
import {c,s} from '../theme';

/** Account removal must remain available before email verification/onboarding. */
export function UnverifiedAccountDelete(){
  const auth=useAccountAuth(),current=useRef(auth);current.current=auth;const {purgeDeletedAccountCache}=useStore();
  const [show,setShow]=useState(false),[confirm,setConfirm]=useState({identityKey:deletionIdentityKey(auth.deletionIdentity),text:''}),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const remove=async()=>{setBusy(true);setError('');const identity=auth.deletionIdentity;const abort=new AbortController();const timer=setTimeout(()=>abort.abort(),18000);try{
    if(!identity||!mayDeleteAccount(confirm,identity))throw new Error('Confirm the current account');
    await finishAccountDeletion(identity,{
      remove:async()=>{
        const token=await auth.getDeletionToken?.();
        if(!token||deletionIdentityKey(current.current.deletionIdentity)!==deletionIdentityKey(identity)||firebaseAuth().currentUser?.uid!==identity.userId)throw new Error('Account changed');
        const response=await fetch(`${apiBase}/v1/account`,{method:'DELETE',signal:abort.signal,headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({confirm:'DELETE'})});
        if(!response.ok)throw new Error('Deletion failed');
      },
      purge:purgeDeletedAccountCache,
      current:()=>current.current.deletionIdentity,
      signOut:auth.signOut,
    });
  }catch{setError('Account deletion could not finish. Please try again or use the support link.');}finally{clearTimeout(timer);setBusy(false);}};
  return <View style={{gap:10}}><Button small variant="ghost" label="Delete this unverified account" disabled={busy} onPress={()=>setShow(!show)}/>{show&&<><Text style={s.muted}>This removes your sign-in and any ReeKnee records associated with it.</Text><Field label="Type DELETE to confirm" value={confirm.text} onChange={text=>setConfirm({identityKey:deletionIdentityKey(auth.deletionIdentity),text})}/><Button variant="danger" label={busy?'Deleting…':'Permanently delete account'} disabled={busy||!mayDeleteAccount(confirm,auth.deletionIdentity)} onPress={()=>void remove()}/></>}{!!error&&<Text accessibilityRole="alert" style={{color:c.red,lineHeight:20}}>{error}</Text>}</View>;
}
