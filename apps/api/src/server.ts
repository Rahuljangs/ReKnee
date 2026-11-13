import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import { createHash, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import { commandSchema, communityCommandSchema, COMMUNITY_CHANNELS, accountBootstrapSchema,assistantReportSchema,aiConsentSchema } from '@reeknee/contracts';
import { DomainError, buildDeviceReminderSchedule, type Store, type ChatBudgetLimits } from '@reeknee/domain';
import { createAgent } from '@reeknee/agent';
import { registerChatRoutes } from './chat.ts';
import { research } from '@reeknee/knowledge';
import type { AccountAuth } from './auth.ts';
import { verifyWebhook } from '@clerk/backend/webhooks';

type Agent = ReturnType<typeof createAgent>;
interface ServerOptions { store: Store; agent: Agent; provider: 'demo'|'hive'; chatBudget?:ChatBudgetLimits; auth?:AccountAuth; clerkWebhook?:{signingSecret:string;instanceId:string}; accessCode?:string; origins?:string[]; webDist?:string; logger?:boolean }
function equalSecret(a:string,b:string) {
  return timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
}


export async function createServer(options:ServerOptions) {
  const {store,agent}=options;
  const app=Fastify({bodyLimit:32*1024,logger:options.logger?{level:'info',redact:['req.headers.authorization','req.headers.cookie','req.headers["x-reeknee-preview-token"]','req.headers["svix-signature"]','res.headers["set-cookie"]'],serializers:{req:(req:{method:string;url:string})=>({method:req.method,url:req.url.split('?')[0]})}}:false,trustProxy:['127.0.0.1','::1']});
  if(options.auth)app.addHook('onReady',async()=>{await store.bindIdentityIssuer(options.auth!.provider??'clerk',options.auth!.issuer);});
  await app.register(cors,{origin:(origin,cb)=>cb(null,!origin || (options.origins??[]).includes(origin)),methods:['GET','HEAD','POST','DELETE','OPTIONS'],credentials:false});
  await app.register(rateLimit,{max:120,timeWindow:'1 minute',keyGenerator:req=>req.ip});
  app.addHook('onSend',async (_req,reply,payload)=>{
    reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer');
    return payload;
  });
  const tokenFrom=(req:FastifyRequest)=>{
    const auth=req.headers.authorization;
    if (!auth?.startsWith('Bearer ') || auth.length>16384 || !auth.slice(7).trim()) throw new DomainError(401,'UNAUTHORIZED','Please sign in again to continue.');
    return auth.slice(7);
  };
  async function actor(req:FastifyRequest) {
    if(options.auth){
      const identity=await options.auth.verify(tokenFrom(req),req.headers.origin);
      const id=await store.resolveAccount(options.auth.provider??'clerk',identity.subject);
      if(!id)throw new DomainError(409,'ACCOUNT_SETUP_REQUIRED','Finish setting up your account to continue.');
      return id;
    }
    const id=await store.resolveSession(tokenFrom(req));
    if(!id)throw new DomainError(401,'UNAUTHORIZED','Your session has expired. Please start a new preview.');
    return id;
  }
  app.setErrorHandler((error,_req,reply)=>{
    if(error instanceof DomainError){if(error.retryAt)reply.header('Retry-After',String(Math.max(1,Math.ceil((Date.parse(error.retryAt)-Date.now())/1000))));return reply.code(error.status).send({error:{code:error.code,message:error.message,...(error.retryAt?{resetAt:error.retryAt}:{})}});}
    if(error instanceof z.ZodError) return reply.code(400).send({error:{code:'INVALID_INPUT',message:'Some fields are missing or invalid. Check the form and try again.'}});
    const status=typeof error==='object'&&error&&'statusCode' in error?error.statusCode:undefined;
    if(status===429)return reply.code(429).send({error:{code:'RATE_LIMITED',message:'Please wait a moment before trying again.'}});
    if(status===413)return reply.code(413).send({error:{code:'TOO_LARGE',message:'This request is too large.'}});
    // Do not put provider payloads, SQL details or health text into general logs.
    app.log.error({errorType:error instanceof Error?error.name:'Unknown'},'Request failed');
    return reply.code(500).send({error:{code:'REQUEST_FAILED',message:'We could not finish this request. Your saved records are still available.'}});
  });
  app.get('/health',async()=>({status:'ok',mode:options.auth?'account-preview':'synthetic-preview',authentication:options.auth?(options.auth.provider??'clerk'):'preview',provider:options.provider,version:'0.5.0',capabilities:{localNotificationSchedule:true,assistantReporting:true,aiConsent:true,webSearch:true,researchSources:'Europe PMC and public reference sources',broadWebSearch:!!process.env.BRAVE_SEARCH_API_KEY,streaming:true,savedActionReceipts:true,interruptedActionRecovery:true,conversations:true,personalReminders:true,community:'private-preview',push:false,clinicalReview:false}}));
  app.post('/v1/demo-session',{config:{rateLimit:{max:10,timeWindow:'1 minute',keyGenerator:(req:FastifyRequest)=>req.ip}}},async req=>{
    if(options.auth)throw new DomainError(404,'NOT_FOUND','Preview account creation is unavailable. Please sign in.');
    const body=z.object({accessCode:z.string().max(200).optional()}).parse(req.body??{});
    if(options.accessCode && !equalSecret(body.accessCode??'',options.accessCode))throw new DomainError(403,'ACCESS_CODE_REQUIRED','Enter the private preview access code.');
    return store.createDemoSession();
  });
  app.post('/v1/account/bootstrap',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async req=>{
    if(!options.auth)throw new DomainError(503,'AUTH_NOT_CONFIGURED','Account sign-in is not available yet. Your preview is still available.');
    const identity=await options.auth.verify(tokenFrom(req),req.headers.origin);
    const body=accountBootstrapSchema.parse(req.body??{});
    const importing='legacyPreviewToken' in body;
    const result=importing?await store.claimPreviewAccount(options.auth.provider??'clerk',identity.subject,body.legacyPreviewToken):await store.getOrCreateAccount(options.auth.provider??'clerk',identity.subject,body.timezone);
    return {snapshot:result.snapshot,existing:result.existing,migratedPreview:importing?true:undefined};
  });
  if(options.auth){
    async function legacyActor(req:FastifyRequest){
      await options.auth!.verify(tokenFrom(req),req.headers.origin);
      const legacy=req.headers['x-reeknee-preview-token'];
      if(typeof legacy!=='string'||legacy.length>512)throw new DomainError(401,'UNAUTHORIZED','Your previous preview could not be verified.');
      const userId=await store.resolveSession(legacy);
      if(!userId)throw new DomainError(401,'UNAUTHORIZED','Your previous preview is no longer available.');
      return userId;
    }
    app.get('/v1/legacy/snapshot',async req=>store.getSnapshot(await legacyActor(req)));
    app.post('/v1/legacy/commands',async req=>store.execute(await legacyActor(req),commandSchema.parse(req.body),'ui'));
    app.get('/v1/legacy/export',async(req,reply)=>{
      const userId=await legacyActor(req);const [snapshot,community]=await Promise.all([store.getSnapshot(userId),store.exportCommunity(userId)]);
      reply.header('Content-Disposition','attachment; filename="reeknee-preview-snapshot.json"');return {...snapshot,community};
    });
    app.post('/v1/legacy/logout',async req=>{await legacyActor(req);await store.revokeSession(req.headers['x-reeknee-preview-token'] as string);return {ok:true};});
  }
  if(options.auth&&(options.auth.provider??'clerk')==='clerk'&&options.clerkWebhook){
    const webhook=options.clerkWebhook;
    await app.register(async scope=>{
      // Scoped parser preserves original bytes for signature verification.
      scope.addContentTypeParser('application/json',{parseAs:'buffer'},(_req,body,done)=>done(null,body));
      scope.post('/v1/webhooks/clerk',async(req,reply)=>{
        const headers=new Headers();
        for(const name of ['svix-id','svix-timestamp','svix-signature']){
          const value=req.headers[name];if(typeof value==='string')headers.set(name,value);
        }
        let event;
        try{event=await verifyWebhook(new Request('https://reeknee.invalid/v1/webhooks/clerk',{method:'POST',headers,body:new Uint8Array(req.body as Buffer)}),{signingSecret:webhook.signingSecret});}
        catch{return reply.code(400).send({error:{code:'INVALID_WEBHOOK',message:'Webhook verification failed.'}});}
        if(event.instance_id!==webhook.instanceId)return reply.code(400).send({error:{code:'INVALID_WEBHOOK',message:'Webhook verification failed.'}});
        if(event.type==='user.deleted'){
          const subject=z.string().regex(/^user_[A-Za-z0-9]+$/).parse(event.data.id);
          await store.deleteClerkAccount(subject);
          await store.markClerkAccountDeletionComplete(subject);
        }
        return {ok:true};
      });
    });
  }
  app.get('/v1/snapshot',async req=>store.getSnapshot(await actor(req)));
  app.get('/v1/device-reminders/schedule',async req=>buildDeviceReminderSchedule(await store.getSnapshot(await actor(req))));
  app.post('/v1/resources/search',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async req=>{await actor(req);const {query}=z.object({query:z.string().trim().min(2).max(160)}).parse(req.body);return research(query);});
  app.post('/v1/commands',async req=>store.execute(await actor(req),commandSchema.parse(req.body),'ui'));

  const chat=registerChatRoutes(app,{store,agent,provider:options.provider,actor,requireAiConsent:!!options.auth,budgetLimits:options.chatBudget});
  app.post('/v1/consents/ai',async req=>{
    const userId=await actor(req),input=aiConsentSchema.parse(req.body);
    const snapshot=await store.setAiConsent(userId,input);if(!input.accepted)chat.cancelUser(userId);
    return {snapshot};
  });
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
  app.post('/v1/messages/:id/report',{config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async req=>{
    const userId=await actor(req);const {id}=z.object({id:z.string().uuid()}).parse(req.params);
    return store.reportAssistantMessage(userId,id,assistantReportSchema.parse(req.body));
  });
  app.post('/v1/logout',async req=>{
    if(options.auth){const identity=await options.auth.verify(tokenFrom(req),req.headers.origin);await options.auth.revokeSession(identity.sessionId);}
    else {await actor(req);await store.revokeSession(tokenFrom(req));}
    return {ok:true};
  });
  app.get('/v1/export',async(req,reply)=>{const userId=await actor(req);const [snapshot,community]=await Promise.all([store.getSnapshot(userId),store.exportCommunity(userId)]);reply.header('Content-Disposition','attachment; filename="reeknee-recovery-snapshot.json"');return {...snapshot,community};});
  app.delete('/v1/account',async req=>{
    z.object({confirm:z.literal('DELETE')}).strict().parse(req.body);
    if(options.auth){
      const identity=await options.auth.verify(tokenFrom(req),req.headers.origin,{purpose:'delete'});
      const provider=options.auth.provider??'clerk';
      await store.deleteProviderAccount(provider,identity.subject);
      // Local data is erased first. A durable queue retries remote deletion if
      // the provider is temporarily unavailable; the tombstone prevents reprovisioning.
      try {await options.auth.deleteUser(identity.subject);await store.markAccountDeletionComplete(provider,identity.subject);}
      catch {return {ok:true,pendingProviderDeletion:true,...(provider==='clerk'?{pendingClerkDeletion:true}:{})};}
    } else {await store.deleteAccount(await actor(req));}
    return {ok:true};
  });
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
