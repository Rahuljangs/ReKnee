/** Web keyboards must never submit a still-composing Hindi or other IME phrase. */
export function shouldSendKey(event:{key?:string;shiftKey?:boolean;isComposing?:boolean;keyCode?:number},composing=false){return event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&!composing&&event.keyCode!==229;}
