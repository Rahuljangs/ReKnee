import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import { createHash, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import { commandSchema, communityCommandSchema, COMMUNITY_CHANNELS } from '@reeknee/contracts';
import { DomainError, type Store } from '@reeknee/domain';
import { createAgent } from '@reeknee/agent';
import { registerChatRoutes } from './chat.ts';
import { research } from '@reeknee/knowledge';

type Agent = ReturnType<typeof createAgent>;
interface ServerOptions { store: Store; agent: Agent; provider: 'demo'|'hive'; accessCode?:string; origins?:string[]; webDist?:string; logger?:boolean }
function equalSecret(a:string,b:string) {
  return timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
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
  app.get('/health',async()=>({status:'ok',mode:'synthetic-preview',provider:options.provider,version:'0.3.0',capabilities:{webSearch:true,researchSources:'Europe PMC and public reference sources',broadWebSearch:!!process.env.BRAVE_SEARCH_API_KEY,streaming:true,savedActionReceipts:true,interruptedActionRecovery:true,conversations:true,personalReminders:true,community:'private-preview',push:false,clinicalReview:false}}));
  app.post('/v1/demo-session',{config:{rateLimit:{max:10,timeWindow:'1 minute',keyGenerator:(req:FastifyRequest)=>req.ip}}},async req=>{
    const body=z.object({accessCode:z.string().max(200).optional()}).parse(req.body??{});
    if(options.accessCode && !equalSecret(body.accessCode??'',options.accessCode))throw new DomainError(403,'ACCESS_CODE_REQUIRED','Enter the private preview access code.');
    return store.createDemoSession();
  });
  app.get('/v1/snapshot',async req=>store.getSnapshot(await actor(req)));
  app.post('/v1/resources/search',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async req=>{await actor(req);const {query}=z.object({query:z.string().trim().min(2).max(160)}).parse(req.body);return research(query);});
  app.post('/v1/commands',async req=>store.execute(await actor(req),commandSchema.parse(req.body),'ui'));

  registerChatRoutes(app,{store,agent,provider:options.provider,actor});
  app.get('/v1/suggestions',{config:{rateLimit:{max:30,timeWindow:'1 minute'}}},async req=>{
    const userId=await actor(req);
    const {conversationId}=z.object({conversationId:z.string().uuid().optional()}).parse(req.query);
    const snapshot=await store.getSnapshot(userId);
    if(conversationId&&!snapshot.conversations.some(c=>c.id===conversationId))throw new DomainError(404,'NOT_FOUND','This conversation is not available.');
    return {suggestions:await agent.suggest(snapshot,conversationId??snapshot.defaultConversationId)};
  });
  app.get('/v1/community',async req=>{
    const userId=await actor(req);
    const {channelId}=z.object({channelId:z.enum(COMMUNITY_CHANNELS).optional()}).parse(req.query);
    return store.getCommunityFeed(userId,channelId,50);
  });
  app.get('/v1/community/posts/:id',async req=>{
    const userId=await actor(req),{id}=z.object({id:z.string().uuid()}).parse(req.params);
    return store.getCommunityThread(userId,id);
  });
  app.post('/v1/community/commands',{config:{rateLimit:{max:20,timeWindow:'1 minute'}}},async req=>{
    const userId=await actor(req),command=communityCommandSchema.parse(req.body);
    return store.executeCommunity(userId,command);
  });
  app.post('/v1/logout',async req=>{await actor(req);await store.revokeSession(tokenFrom(req));return {ok:true};});
  app.get('/v1/export',async(req,reply)=>{const userId=await actor(req);const [snapshot,community]=await Promise.all([store.getSnapshot(userId),store.exportCommunity(userId)]);reply.header('Content-Disposition','attachment; filename="reeknee-recovery-snapshot.json"');return {...snapshot,community};});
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
