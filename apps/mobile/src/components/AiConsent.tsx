import React,{useState} from 'react';
import {Text,View} from 'react-native';
import {AI_CONSENT_VERSION,hasCurrentAiConsent,type Snapshot} from '@reeknee/contracts';
import {useStore} from '../state';
import {Button,Icon,Sheet,openSource} from './ui';
import {c,s} from '../theme';

export function hasAiConsent(snapshot:Snapshot){return hasCurrentAiConsent(snapshot.aiConsent);}
export function AiConsentSheet({onClose,onAccepted}:{onClose:()=>void;onAccepted?:()=>void}){
  const {api,refresh}=useStore();const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const accept=async()=>{setBusy(true);setError('');try{await api('/v1/consents/ai',{version:AI_CONSENT_VERSION,accepted:true});await refresh();onAccepted?.();onClose();}catch{setError('Your choice could not be saved. Please reconnect and try again.');}finally{setBusy(false);}};
  return <Sheet title="Before we talk" subtitle="You choose what to share with the AI service." onClose={onClose}><Icon name="chatbubble-ellipses-outline" color={c.teal} size={34}/><Text style={s.body}>To generate replies, ReeKnee sends your chat messages and relevant saved recovery context to Hive, our third-party AI provider.</Text><Text style={s.muted}>That context can include your profile, concerns, plans and earlier conversations. It may contain health information. Dictated words become text before you send them; this chat feature does not send your audio to Hive.</Text><Text style={s.muted}>Only send details you’re comfortable sharing. AI can make mistakes and does not replace medical care. You can use your journal and routines without AI chat, and withdraw this permission in Preferences.</Text><Button small label="Read the privacy policy" variant="ghost" onPress={()=>openSource('https://reeknee.web.app/privacy.html')}/>{!!error&&<Text accessibilityRole="alert" style={{color:c.red,lineHeight:20}}>{error}</Text>}<Button label={busy?'Saving your choice…':'I agree to AI processing'} disabled={busy} onPress={()=>void accept()}/><Button label="Not now" variant="ghost" disabled={busy} onPress={onClose}/></Sheet>;
}
export function AiConsentSettings(){
  const {snapshot,accountMode,api,refresh}=useStore();const [show,setShow]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  if(accountMode!=='firebase'||!snapshot)return null;const accepted=hasAiConsent(snapshot);
  return <View style={[s.card,{gap:12}]}><Text style={s.h2}>Your AI sharing choice</Text><Text style={s.muted}>{accepted?'You allowed chat messages and relevant recovery context to be sent to Hive for AI replies.':'AI chat is waiting for your permission to send messages and relevant recovery context to Hive.'}</Text><Button label={accepted?'Withdraw AI permission':'Review AI sharing'} variant="soft" disabled={busy} onPress={()=>{if(!accepted){setShow(true);return;}setBusy(true);setError('');void api('/v1/consents/ai',{version:AI_CONSENT_VERSION,accepted:false}).then(refresh).catch(()=>setError('Your choice could not be saved. Please try again.')).finally(()=>setBusy(false));}}/><Text style={s.muted}>Withdrawing stops future AI requests. It does not recall information already sent or delete your saved history. Account deletion is available below.</Text>{!!error&&<Text style={{color:c.red}}>{error}</Text>}{show&&<AiConsentSheet onClose={()=>setShow(false)}/>}</View>;
}
