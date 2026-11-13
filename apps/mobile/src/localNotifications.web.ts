import {createNotificationSync} from './notificationSync';
export const deviceNotificationsAvailable=false;
export const deviceReminderSync=createNotificationSync({list:async()=>[],cancel:async()=>{},schedule:async()=>''});
export function setNotificationOwner(_owner:string|null){}
export async function cancelDeviceReminders(){}
export async function notificationPermission(_request=false){return false;}
export function listenForReminderOpen(_callback:(owner:string,id:string)=>void){return()=>{};}
export async function clearReminderOpen(){}
