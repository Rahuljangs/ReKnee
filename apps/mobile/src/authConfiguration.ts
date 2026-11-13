export interface FirebasePublicConfig {apiKey?:string;authDomain?:string;projectId?:string;appId?:string}
export function authConfiguration(mode:string|undefined,config:FirebasePublicConfig){
  if(!mode||mode==='preview')return {mode:'preview' as const};
  if(mode==='firebase'&&config.apiKey&&config.authDomain&&config.projectId&&config.appId)return {mode:'firebase' as const,config:{apiKey:config.apiKey,authDomain:config.authDomain,projectId:config.projectId,appId:config.appId}};
  return {mode:'unavailable' as const,error:'Account sign-in is not configured for this build. Please try again after the app is updated.'};
}
