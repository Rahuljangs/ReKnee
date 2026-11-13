import { createStore } from '@reeknee/domain';
import { createAgent } from '@reeknee/agent';
import { readConfig } from './config.ts';
import { createServer } from './server.ts';
import { createAccountAuth } from './auth.ts';
import { createFirebaseAccountAuth } from './firebase-auth.ts';

const config=await readConfig();
const store=createStore(config.databaseUrl);
await store.migrate();
const agent=createAgent({provider:config.provider,apiKey:config.apiKey,model:config.model,reasoningEffort:config.reasoningEffort as 'none'|'low'|'high'|'max'});
const server=await createServer({store,agent,provider:config.provider,chatBudget:config.provider==='hive'?config.chatBudget:undefined,auth:config.firebase?createFirebaseAccountAuth(config.firebase):config.clerk?createAccountAuth(config.clerk):undefined,clerkWebhook:config.clerkWebhook,accessCode:config.accessCode,origins:config.origins,webDist:config.webDist,logger:true});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{await server.close();await store.close();process.exit(0);});
await server.listen({host:config.host,port:config.port});
