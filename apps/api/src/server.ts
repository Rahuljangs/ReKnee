import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import { commandSchema, chatRequestSchema, type ChatResponse, type Command, type CommandDraft } from '@reeknee/contracts';
import { DomainError, type Store } from '@reeknee/domain';
import { createAgent, AgentError } from '@reeknee/agent';
import { searchWeb } from '@reeknee/knowledge';

type Agent = ReturnType<typeof createAgent>;
interface ServerOptions { store: Store; agent: Agent; provider: 'demo'|'hive'; accessCode?:string; origins?:string[]; webDist?:string; logger?:boolean }
function equalSecret(a:string,b:string) {
  return timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
}
function actionId(messageId:string,index:number) {
  const h=createHash('sha256').update(`${messageId}:mutation:${index}`).digest('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
}

export async function createServer(options:ServerOptions) {
  const {store,agent}=options;
  const app=Fastify({bodyLimit:32*1024,logger:options.logger?{level:'info',redact:['req.headers.authorization','req.headers.cookie','res.headers.set-cookie'],serializers:{req:(req:{method:string;url:string})=>({method:req.method,url:req.url.split('?')[0]})}}:false,trustProxy:['127.0.0.1','::1']});
  await app.register(cors,{origin:(origin,cb)=>cb(null,!origin || (options.origins??[]).includes(origin)),credentials:false});
  await app.register(rateLimit,{max:120,timeWindow:'1 minute',keyGenerator:req=>req.ip});
  app.addHook('onSend',async (_req,reply,payload)=>{
    reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer');
    return payload;
  });
  const tokenFrom=(req:FastifyRequest)=>{
    const auth=req.headers.authorization;
    if (!auth?.startsWith('Bearer ') || auth.length>512) throw new DomainError(401,'UNAUTHORIZED','Your session has expired. Please start a new preview.');
    return auth.slice(7);
  };
  async function actor(req:FastifyRequest) {
    const id=await store.resolveSession(tokenFrom(req));
    if(!id)throw new DomainError(401,'UNAUTHORIZED','Your session has expired. Please start a new preview.');
    return id;
  }
  app.setErrorHandler((error,_req,reply)=>{
    if(error instanceof DomainError) return reply.code(error.status).send({error:{code:error.code,message:error.message}});
    if(error instanceof z.ZodError) return reply.code(400).send({error:{code:'INVALID_INPUT',message:'Some fields are missing or invalid. Check the form and try again.'}});
    const status=typeof error==='object'&&error&&'statusCode' in error?error.statusCode:undefined;
    if(status===429)return reply.code(429).send({error:{code:'RATE_LIMITED',message:'Please wait a moment before trying again.'}});
    if(status===413)return reply.code(413).send({error:{code:'TOO_LARGE',message:'This request is too large.'}});
    // Do not put provider payloads, SQL details or health text into general logs.
    app.log.error({errorType:error instanceof Error?error.name:'Unknown'},'Request failed');
    return reply.code(500).send({error:{code:'REQUEST_FAILED',message:'We could not finish this request. Your saved records are still available.'}});
  });
  app.get('/health',async()=>({status:'ok',mode:'synthetic-preview',provider:options.provider,version:'0.1.0',capabilities:{webSearch:!!process.env.BRAVE_SEARCH_API_KEY,push:false,clinicalReview:false}}));
  app.post('/v1/demo-session',{config:{rateLimit:{max:10,timeWindow:'1 minute',keyGenerator:(req:FastifyRequest)=>req.ip}}},async req=>{
    const body=z.object({accessCode:z.string().max(200).optional()}).parse(req.body??{});
    if(options.accessCode && !equalSecret(body.accessCode??'',options.accessCode))throw new DomainError(403,'ACCESS_CODE_REQUIRED','Enter the private preview access code.');
    return store.createDemoSession();
  });
  app.get('/v1/snapshot',async req=>store.getSnapshot(await actor(req)));
  app.post('/v1/resources/search',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async req=>{await actor(req);const {query}=z.object({query:z.string().trim().min(2).max(160)}).parse(req.body);return searchWeb(query);});
  app.post('/v1/commands',async req=>store.execute(await actor(req),commandSchema.parse(req.body),'ui'));

  let activeTurns=0;
  const busyUsers=new Set<string>();
  app.post('/v1/chat',{config:{rateLimit:{max:20,timeWindow:'1 minute'}}},async(req,reply)=>{
    const userId=await actor(req);
    const body=chatRequestSchema.parse(req.body);
    const prior=await store.getChatTurn(userId,body.messageId);
    if(prior) {
      // beginChatTurn verifies that the same ID was not reused with different content.
      const duplicate=await store.beginChatTurn(userId,body);
      if(duplicate.status==='completed')return {...duplicate.response,snapshot:await store.getSnapshot(userId),replayed:true};
    }
    if(activeTurns>=5)throw new DomainError(429,'AI_BUSY','The companion is busy. Please try again in a moment.');
    if(busyUsers.has(userId))throw new DomainError(409,'TURN_BUSY','Please let your current message finish before sending another.');
    activeTurns++;busyUsers.add(userId);
    let leaseId:string|undefined;
    try {
      const turn=await store.beginChatTurn(userId,body);
      if(turn.status==='completed')return {...turn.response,snapshot:await store.getSnapshot(userId),replayed:true};
      if(turn.status==='busy')throw new DomainError(409,'TURN_BUSY','This message is still being processed.');
      leaseId=turn.leaseId;
      let mutationIndex=0;
      const result=await agent.run({messageId:body.messageId,content:body.content,snapshot:turn.snapshot},{
        getSnapshot:()=>store.getSnapshot(userId),
        execute:async (draft:CommandDraft)=>{
          const command=commandSchema.parse({...draft,operationId:actionId(body.messageId,mutationIndex++),sourceMessageId:body.messageId}) as Command;
          return store.execute(userId,command,'chat',leaseId);
        }
      });
      const response:ChatResponse={message:{id:randomUUID(),role:'assistant',content:result.content,resourceIds:result.resourceIds,createdAt:new Date().toISOString()},snapshot:await store.getSnapshot(userId),provider:options.provider,replayed:false};
      await store.finishChatTurn(userId,body.messageId,response,leaseId);
      return (await store.getChatTurn(userId,body.messageId))??response;
    } catch(error) {
      if(leaseId)await store.failChatTurn(userId,body.messageId,leaseId);
      if(error instanceof DomainError || error instanceof z.ZodError)throw error;
      app.log.warn({errorType:error instanceof Error?error.name:'Unknown'},'Companion unavailable');
      if(error instanceof AgentError && error.code==='RATE_LIMITED') {
        const retryAfter=Math.min(3600,Math.max(1,Math.ceil(error.retryAfterSeconds??30)));
        return reply.header('Retry-After',String(retryAfter)).code(429).send({error:{code:'COMPANION_RATE_LIMITED',message:'The AI provider is busy. Please wait and retry this message when ready.'}});
      }
      if(error instanceof AgentError && error.code==='PROVIDER_TIMEOUT')return reply.code(504).send({error:{code:'COMPANION_TIMEOUT',message:'The companion took too long to respond. Your message is saved; you can retry it when ready.'}});
      return reply.code(503).send({error:{code:'COMPANION_UNAVAILABLE',message:'The companion could not finish. Your message and any saved changes remain available. Retry this message when ready.'}});
    } finally {activeTurns--;busyUsers.delete(userId);}
  });
  app.post('/v1/logout',async req=>{await actor(req);await store.revokeSession(tokenFrom(req));return {ok:true};});
  app.get('/v1/export',async(req,reply)=>{const snapshot=await store.getSnapshot(await actor(req));reply.header('Content-Disposition','attachment; filename="reeknee-recovery-snapshot.json"');return snapshot;});
  app.delete('/v1/account',async req=>{const userId=await actor(req);z.object({confirm:z.literal('DELETE')}).parse(req.body);await store.deleteAccount(userId);return {ok:true};});
  if(options.webDist){
    // Expo exports fonts beneath assets/__node_modules/.pnpm. This root is
    // exclusively the static export, never the source tree or configuration.
    await app.register(staticFiles,{root:resolve(options.webDist),prefix:'/',wildcard:false,serveDotFiles:true});
    app.setNotFoundHandler(async(req,reply)=>{
      if(req.method==='GET'&&!req.url.startsWith('/v1/'))return reply.sendFile('index.html');
      return reply.code(404).send({error:{code:'NOT_FOUND',message:'This endpoint does not exist.'}});
    });
  }
  return app;
}
