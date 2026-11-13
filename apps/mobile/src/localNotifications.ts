import {Platform} from 'react-native';
import * as Notifications from 'expo-notifications';
import {createNotificationSync,reminderFingerprint,reminderNamespace} from './notificationSync';

export const deviceNotificationsAvailable=true;
const channel='saved-reminders';
let activeOwner:string|null=null;
Notifications.setNotificationHandler({handleNotification:async notification=>{
  const data=notification.request.content.data??{};
  const allowed=data.namespace===reminderNamespace&&data.owner===activeOwner;
  return {shouldShowBanner:allowed,shouldShowList:allowed,shouldPlaySound:allowed,shouldSetBadge:false};
}});
export const deviceReminderSync=createNotificationSync({
  list:async()=> (await Notifications.getAllScheduledNotificationsAsync()).map(item=>({identifier:item.identifier,data:item.content.data??{}})),
  cancel:async identifier=>{await Notifications.cancelScheduledNotificationAsync(identifier);},
  schedule:async(owner,occurrence)=>Notifications.scheduleNotificationAsync({
    content:{title:'ReeKnee reminder',body:'A saved reminder is ready. Open ReeKnee to check in.',sound:'default',data:{namespace:reminderNamespace,owner,fingerprint:reminderFingerprint(occurrence),reminderId:occurrence.reminderId}},
    trigger:{type:Notifications.SchedulableTriggerInputTypes.DATE,date:new Date(occurrence.fireAt),channelId:channel,delivery:'bestEffort'},
  }),
});
export function setNotificationOwner(owner:string|null){activeOwner=owner;}
export async function cancelDeviceReminders(){activeOwner=null;await deviceReminderSync.cancel();await Notifications.dismissAllNotificationsAsync();}
export async function notificationPermission(request=false){
  if(Platform.OS==='android')await Notifications.setNotificationChannelAsync(channel,{name:'Saved reminders',importance:Notifications.AndroidImportance.DEFAULT,lockscreenVisibility:Notifications.AndroidNotificationVisibility.PRIVATE});
  const result=request?await Notifications.requestPermissionsAsync({ios:{allowAlert:true,allowSound:true,allowBadge:false}}):await Notifications.getPermissionsAsync();
  return result.granted||result.ios?.status===Notifications.IosAuthorizationStatus.PROVISIONAL;
}
export function listenForReminderOpen(callback:(owner:string,id:string)=>void){
  const receive=(response:Notifications.NotificationResponse|null)=>{const data=response?.notification.request.content.data;if(data?.namespace===reminderNamespace&&typeof data.owner==='string'&&typeof data.reminderId==='string')callback(data.owner,data.reminderId);};
  let active=true;void Notifications.getLastNotificationResponseAsync().then(value=>{if(active)receive(value);}).catch(()=>{});
  const sub=Notifications.addNotificationResponseReceivedListener(receive);
  return()=>{active=false;sub.remove();};
}
export async function clearReminderOpen(){await Notifications.clearLastNotificationResponseAsync();}
