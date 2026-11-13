/** SDK persistence operations are serialized, including reads and deletion. */
export function createAuthPersistence(read:(key:string)=>Promise<string|null>,write:(key:string,value:string|null)=>Promise<void>){
  let pending:Promise<unknown>=Promise.resolve();
  function serialize<T>(work:()=>Promise<T>):Promise<T>{const next=pending.catch(()=>undefined).then(work);pending=next;return next;}
  const key=(value:string)=>`firebase.auth.sdk.${value}`;
  return {getItem:(value:string)=>serialize(()=>read(key(value))),setItem:(value:string,data:string)=>serialize(()=>write(key(value),data)),removeItem:(value:string)=>serialize(()=>write(key(value),null))};
}
