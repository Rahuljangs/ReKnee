import { PgBoss } from 'pg-boss';
import { createStore } from '@reeknee/domain';
import { defaultDatabaseUrl } from './config.ts';

const url=process.env.DATABASE_URL??defaultDatabaseUrl;
const store=createStore(url);await store.migrate();
const boss=new PgBoss({connectionString:url,max:2});
boss.on('error',()=>console.error('Background queue error; inspect connection and job health.'));
await boss.start();
await boss.createQueue('reeknee-followups',{retryLimit:3,retryDelay:30,expireInSeconds:120});
await boss.schedule('reeknee-followups','* * * * *',{}, {tz:'UTC'});
await boss.work('reeknee-followups',async()=>{await store.processDueFollowups();await store.processDueReminders();});
console.info('ReeKnee follow-up worker ready; notifications are in-app during the synthetic preview.');
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{await boss.stop({graceful:true});await store.close();process.exit(0);});
