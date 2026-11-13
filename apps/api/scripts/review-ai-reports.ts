/** Operator-only, never an HTTP route or agent tool. Listing excludes private text. */
import {z} from 'zod';
import {createStore} from '@reeknee/domain';
const databaseUrl=process.env.DATABASE_URL;if(!databaseUrl)throw new Error('Set DATABASE_URL explicitly for the intended environment.');
const [action,id,decision,...note]=process.argv.slice(2);
if(!['list','inspect','review'].includes(action??''))throw new Error('Usage: review-ai-reports.ts list | inspect <id> | review <id> acknowledged|action_taken|dismissed <note>');
const store=createStore(databaseUrl);
try{
 if(action==='list')console.log(JSON.stringify(await store.listAssistantReports(50),null,2));
 else if(action==='inspect')console.log(JSON.stringify(await store.getAssistantReportForReview(z.string().uuid().parse(id)),null,2));
 else{await store.reviewAssistantReport(z.string().uuid().parse(id),z.enum(['acknowledged','action_taken','dismissed']).parse(decision),note.join(' '));console.log(JSON.stringify({ok:true,id,decision}));}
}finally{await store.close();}
