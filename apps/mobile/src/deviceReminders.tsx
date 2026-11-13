import React,{createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import {AppState,Linking,Text,View} from 'react-native';
import type {DeviceReminderSchedule} from '@reeknee/contracts';
import {useStore} from './state';
import {useAccountAuth} from './authContext';
import {readValue,writeValue} from './storage';
import {pendingReminderChanges} from './notificationSync';
import {cancelDeviceReminders,clearReminderOpen,deviceNotificationsAvailable,deviceReminderSync,listenForReminderOpen,notificationPermission,setNotificationOwner} from './localNotifications';
import {Button} from './components/ui';
import {c,s} from './theme';

type ReminderContext={enabled:boolean;busy:boolean;count:number;validUntil:string|null;error:string;toggle:(value:boolean)=>Promise<void>;refresh:()=>Promise<void>;openedId:string|null;consumeOpen:()=>void};
const Context=createContext<ReminderContext|null>(null);
export function DeviceRemindersProvider({children}:{children:React.ReactNode}){
  const {snapshot,queue,api,legacyReview,screenIdentity}=useStore();const auth=useAccountAuth();
  const owner=snapshot&&!legacyReview?(auth.userId?`firebase:${auth.userId}`:`preview:${snapshot.defaultConversationId}`):null;
  const [enabled,setEnabled]=useState(false),[readyFor,setReadyFor]=useState<string|null>(null),[busy,setBusy]=useState(false),[count,setCount]=useState(0),[validUntil,setValidUntil]=useState<string|null>(null),[error,setError]=useState(''),[opened,setOpened]=useState<{owner:string;id:string}|null>(null),[tick,setTick]=useState(0);
  const identity=`${screenIdentity}:${owner}`;const ready=readyFor===identity;const blocked=pendingReminderChanges(queue);
  const configuring=useRef(false);const generation=useRef(0),current=useRef({owner,enabled,blocked,api,ready});current.current={owner,enabled,blocked,api,ready};
  useEffect(()=>{const version=++generation.current;configuring.current=false;setEnabled(false);setReadyFor(null);setBusy(false);setCount(0);setValidUntil(null);setError('');setNotificationOwner(null);
    void cancelDeviceReminders().then(async()=>{const saved=owner?await readValue<boolean>(`device-reminders:${owner}`):false;if(version===generation.current){setEnabled(saved===true);setReadyFor(identity);}}).catch(()=>{if(version===generation.current){setError('This device could not reset its reminders. Reopen the app before relying on them.');setReadyFor(identity);}});
    return()=>{++generation.current;setNotificationOwner(null);void cancelDeviceReminders().catch(()=>{});};
  },[owner,screenIdentity]);
  const refresh=useCallback(async()=>{
    if(!deviceNotificationsAvailable)return;
    const state=current.current;
    if(!state.ready||configuring.current)return;
    const version=++generation.current;
    setBusy(true);setError('');
    try{
      if(!state.owner||!state.enabled||state.blocked){await cancelDeviceReminders();if(version===generation.current){setCount(0);setValidUntil(null);}return;}
      const allowed=await notificationPermission();
      if(version!==generation.current||current.current.owner!==state.owner)return;
      if(!allowed){await cancelDeviceReminders();if(version===generation.current){setCount(0);setValidUntil(null);setError('Notifications are off in device settings. You can still use your in-app inbox.');}return;}
      const schedule=await state.api<DeviceReminderSchedule>('/v1/device-reminders/schedule');
      if(version!==generation.current||current.current.owner!==state.owner)return;
      setNotificationOwner(state.owner);
      const total=await deviceReminderSync.reconcile(state.owner,schedule);
      if(version===generation.current){setCount(total);setValidUntil(schedule.validUntil);}
    }catch{if(version===generation.current)setError('Could not refresh the device schedule. Previously saved notifications may still arrive; reopen and sync when connected.');}
    finally{if(version===generation.current)setBusy(false);}
  },[]);
  useEffect(()=>{if(ready)void refresh();},[ready,enabled,snapshot?.revision,blocked,tick,refresh]);
  useEffect(()=>{const sub=AppState.addEventListener('change',state=>{if(state==='active')setTick(v=>v+1);});return()=>sub.remove();},[]);
  useEffect(()=>listenForReminderOpen((notificationOwner,id)=>setOpened({owner:notificationOwner,id})),[]);
  const toggle=async(value:boolean)=>{
    const account=current.current.owner;if(!account||!current.current.ready)return;const version=++generation.current;configuring.current=true;setBusy(true);setError('');
    try{
      if(value&&!await notificationPermission(true)){if(version===generation.current)setError('Allow notifications in device settings to enable reminders.');return;}
      if(version!==generation.current||current.current.owner!==account)return;
      await writeValue(`device-reminders:${account}`,value);
      if(version!==generation.current||current.current.owner!==account)return;
      if(!value)await cancelDeviceReminders();
      if(version===generation.current){setEnabled(value);if(!value){setCount(0);setValidUntil(null);}}
    }catch{if(version===generation.current)setError('This device could not update reminder settings. Please try again.');}
    finally{if(version===generation.current){configuring.current=false;setBusy(false);setTick(v=>v+1);}}
  };
  const openedId=opened?.owner===owner&&snapshot?.reminders.some(v=>v.id===opened.id)?opened.id:null;
  return <Context.Provider value={{enabled,busy,count,validUntil,error,toggle,refresh,openedId,consumeOpen:()=>{setOpened(null);void clearReminderOpen().catch(()=>{});}}}>{children}</Context.Provider>;
}
export function useDeviceReminders(){const value=useContext(Context);if(!value)throw new Error('DeviceRemindersProvider missing');return value;}
export function DeviceReminderSettings(){
  const {enabled,busy,count,validUntil,error,toggle,refresh}=useDeviceReminders();const {legacyReview,queue}=useStore();
  return <View style={[s.card,{gap:12}]}><Text style={s.h2}>Reminders on this device</Text><Text style={s.muted}>{deviceNotificationsAvailable?'With your permission, your phone can show saved personal reminders even when ReeKnee is closed. Lock-screen text stays generic.':'In this browser, reminders appear in your in-app inbox. Device notifications are available in the Android and iOS app.'}</Text>{deviceNotificationsAvailable&&!legacyReview&&<><Button label={enabled?'Turn off device reminders':'Enable device reminders'} variant="soft" disabled={busy} onPress={()=>void toggle(!enabled)}/>{enabled&&<><Text style={s.muted}>{pendingReminderChanges(queue)?'Paused while changes to your schedule are reviewed or synced.':`${count} upcoming notification${count===1?'':'s'} saved on this phone.`}{validUntil?` Schedule checked through ${new Date(validUntil).toLocaleString()}.`:''}</Text><Button small label={busy?'Refreshing…':'Refresh device schedule'} variant="ghost" disabled={busy} onPress={()=>void refresh()}/></>}<Text style={{fontSize:11,lineHeight:18,color:c.muted}}>Up to 60 notifications over the next 14 days. Open ReeKnee regularly to refresh them. Quiet hours and rest days apply. Changes on another device take effect here after syncing. Your phone may delay delivery; these are not critical or medical alarms.</Text></>}{!!error&&<><Text accessibilityRole="alert" style={{color:c.red,lineHeight:20}}>{error}</Text><Button small label="Open device settings" variant="ghost" onPress={()=>void Linking.openSettings()}/></>}</View>;
}
