import { PgBoss } from 'pg-boss';
import { createStore } from '@reeknee/domain';
import { readConfig } from './config.ts';
import { createAccountAuth } from './auth.ts';
import { createFirebaseAccountAuth } from './firebase-auth.ts';

const config=await readConfig();
const url=config.databaseUrl;
const auth=config.firebase?createFirebaseAccountAuth(config.firebase):config.clerk?createAccountAuth(config.clerk):undefined;
const store=createStore(url);await store.migrate();
if(auth)await store.bindIdentityIssuer(auth.provider??'clerk',auth.issuer);
const boss=new PgBoss({connectionString:url,max:2});
boss.on('error',()=>console.error('Background queue error; inspect connection and job health.'));
await boss.start();
await boss.createQueue('reeknee-followups',{retryLimit:3,retryDelay:30,expireInSeconds:120});
await boss.schedule('reeknee-followups','* * * * *',{}, {tz:'UTC'});
await boss.work('reeknee-followups',async()=>{await store.processDueFollowups();await store.processDueReminders();});
if(auth){
  await boss.createQueue('reeknee-account-cleanup',{retryLimit:3,retryDelay:30,expireInSeconds:120});
  await boss.schedule('reeknee-account-cleanup','* * * * *',{}, {tz:'UTC'});
  await boss.work('reeknee-account-cleanup',async()=>{
    for(const pending of await store.listPendingAccountDeletions(auth.provider??'clerk',20)){
      await auth.deleteUser(pending.subject);
      await store.markAccountDeletionComplete(auth.provider??'clerk',pending.subject);
    }
  });
}
console.info('ReeKnee follow-up and account cleanup worker ready.');
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{await boss.stop({graceful:true});await store.close();process.exit(0);});
