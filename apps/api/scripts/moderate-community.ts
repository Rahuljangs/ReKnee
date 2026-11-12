/** Operator-only CLI. Never registered as an HTTP route or an AI tool. */
import { z } from 'zod';
import { createStore } from '@reeknee/domain';

const databaseUrl=process.env.DATABASE_URL;
if(!databaseUrl)throw new Error('Set DATABASE_URL explicitly for the intended environment before moderation.');
const [action,...args]=process.argv.slice(2);
if(!['list','approve','remove'].includes(action??''))throw new Error('Usage: moderate-community.ts list | approve|remove post|comment <id> <reason>');
const store=createStore(databaseUrl);
try {
  if(action==='list')console.log(JSON.stringify(await store.listPendingCommunity(50),null,2));
  else {
    const targetType=z.enum(['post','comment']).parse(args[0]),id=z.string().uuid().parse(args[1]);
    const reason=z.string().trim().min(3).max(1000).parse(args.slice(2).join(' '));
    await store.moderateCommunity(targetType,id,action as 'approve'|'remove',reason);
    console.log(JSON.stringify({ok:true,decision:action,targetType,id}));
  }
}finally{await store.close();}
