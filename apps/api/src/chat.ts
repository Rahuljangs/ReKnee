import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { chatRequestSchema, commandSchema, type AgentResult, type ChatResponse, type Command, type CommandDraft, type SourceCitation, type SavedAction } from '@reeknee/contracts';
import { DomainError, savedAction, describeCommittedChange, type Store, type ChatBudgetLimits } from '@reeknee/domain';
import { AgentError, createAgent } from '@reeknee/agent';

type Agent = ReturnType<typeof createAgent>;
type Options = {store:Store;agent:Agent;provider:'demo'|'hive';requireAiConsent?:boolean;budgetLimits?:ChatBudgetLimits;actor:(request:FastifyRequest)=>Promise<string>};
function actionId(messageId:string,index:number) {
  const h=createHash('sha256').update(`${messageId}:mutation:${index}`).digest('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
}
function safeSources(sources:SourceCitation[]|undefined):SourceCitation[] {
  return (sources??[]).filter(source=>{
    try {const url=new URL(source.url);return url.protocol==='https:'&&!url.username&&!url.password;}catch{return false;}
  }).slice(0,12);
}
export function chatFailure(error:unknown):{status:number;code:string;message:string;retryAfter?:number;resetAt?:string} {
  if(error instanceof DomainError)return {status:error.status,code:error.code,message:error.message,...(error.retryAt?{resetAt:error.retryAt,retryAfter:Math.max(1,Math.ceil((Date.parse(error.retryAt)-Date.now())/1000))}:{})};
  if(error instanceof AgentError && error.code==='RATE_LIMITED')return {
    status:429,code:'COMPANION_RATE_LIMITED',message:'The AI provider is busy. Please wait and retry this message when ready.',
    retryAfter:Math.min(3600,Math.max(1,Math.ceil(error.retryAfterSeconds??30)))
  };
  if(error instanceof AgentError && error.code==='PROVIDER_TIMEOUT')return {status:504,code:'COMPANION_TIMEOUT',message:'The companion took too long to respond. Your message is saved; you can retry it when ready.'};
  return {status:503,code:'COMPANION_UNAVAILABLE',message:'The companion could not finish. Your message and any saved changes remain available. Retry this message when ready.'};
}

export function registerChatRoutes(app:FastifyInstance,{store,agent,provider,actor,requireAiConsent=false,budgetLimits}:Options) {
  // JSON and streaming transports share the same capacity and durable lease.
  let activeTurns=0;
  const busyUsers=new Set<string>();
  const controllers=new Map<string,AbortController>();
  async function prepare(request:FastifyRequest) {
    const userId=await actor(request), body=chatRequestSchema.parse(request.body);
    const prior=await store.getChatTurn(userId,body.messageId);
    if(prior) {
      const checked=await store.beginChatTurn(userId,body,requireAiConsent,budgetLimits);
      if(checked.status==='completed')return {completed:{...checked.response,replayed:true}};
    }
    if(activeTurns>=5)throw new DomainError(429,'AI_BUSY','The companion is busy. Please try again in a moment.');
    if(busyUsers.has(userId))throw new DomainError(409,'TURN_BUSY','Please let your current message finish before sending another.');
    activeTurns++;busyUsers.add(userId);
    const controller=new AbortController();controllers.set(userId,controller);
    let released=false;
    const release=()=>{if(!released){released=true;activeTurns--;busyUsers.delete(userId);controllers.delete(userId);}};
    try {
      const turn=await store.beginChatTurn(userId,body,requireAiConsent,budgetLimits);
      if(turn.status==='completed'){release();return {completed:{...turn.response,replayed:true}};}
      if(turn.status==='busy')throw new DomainError(409,'TURN_BUSY','This message is still being processed.');
      return {claimed:{userId,body,turn,release,controller}};
    }catch(error){release();throw error;}
  }
  type Claimed=NonNullable<Awaited<ReturnType<typeof prepare>>['claimed']>;
  async function run(claimed:Claimed,callbacks:{signal?:AbortSignal;onDelta?:(text:string)=>void;onStatus?:(status:{phase:string;label:string;tool?:string})=>void}={}) {
    const {userId,body,turn,release,controller}=claimed;
    const signal=callbacks.signal?AbortSignal.any([callbacks.signal,controller.signal]):controller.signal;
    const conversationId=body.conversationId??turn.snapshot.defaultConversationId;
    let latestSnapshot=turn.snapshot,streamed='',mutationIndex=0;
    const actions:SavedAction[]=[],changes:string[]=[];
    const stream=(text:string)=>{streamed+=text;callbacks.onDelta?.(text);};
    async function finish(result:AgentResult) {
      const uniqueActions=[...new Map(actions.map(a=>[`${a.type}:${a.id}`,a])).values()];
      const response:ChatResponse={message:{id:randomUUID(),role:'assistant',content:result.content,resourceIds:result.resourceIds,
        conversationId,sources:safeSources(result.sources),suggestions:(result.suggestions??[]).filter(s=>typeof s==='string'&&s.trim()).map(s=>s.trim().slice(0,180)).slice(0,4),actions:uniqueActions,
        createdAt:new Date().toISOString()},snapshot:latestSnapshot,provider,replayed:false};
      // The committed completion includes its canonical snapshot. A later failed read
      // must never turn a successful transaction into an apparent failed save.
      return store.finishChatTurn(userId,body.messageId,response,turn.leaseId);
    }
    async function recover(earlierAttempt:boolean) {
      const note=`${earlierAttempt?'Your earlier attempt saved these changes before the reply was interrupted:':'The reply was interrupted. These changes were saved:'}\n\n${[...new Set(changes)].map(c=>`• ${c}`).join('\n')}\n\nI have not confirmed any other requested changes. Open the saved items below to check them; tell me what you would like to do next.`;
      if(!streamed)callbacks.onStatus?.({phase:'writing',label:'Showing saved changes…'});
      stream((streamed?'\n\n':'')+note);
      return finish({content:streamed,resourceIds:[],sources:[],suggestions:[]});
    }
    try {
      if(requireAiConsent)await store.requireAiConsent(userId);
      if(signal.aborted)throw signal.reason;
      const recovered=await store.getCommittedChatActions(userId,body.messageId);
      if(recovered.changes.length){actions.push(...recovered.actions);changes.push(...recovered.changes);return await recover(true);}
      const result=await agent.run({messageId:body.messageId,content:body.content,snapshot:turn.snapshot,conversationId},{
        getSnapshot:async()=>{if(requireAiConsent)await store.requireAiConsent(userId);latestSnapshot=await store.getSnapshot(userId);return latestSnapshot;},
        getCommunity:input=>input.postId?store.getCommunityThread(userId,input.postId):store.getCommunityFeed(userId,input.channel,20),
        execute:async(draft:CommandDraft)=>{
          if(signal.aborted)throw signal.reason;
          const command=commandSchema.parse({...draft,operationId:actionId(body.messageId,mutationIndex++),sourceMessageId:body.messageId}) as Command;
          const committed=await store.execute(userId,command,'chat',turn.leaseId);
          latestSnapshot=committed.snapshot;
          const receipt=savedAction(command,committed);if(receipt)actions.push(receipt);
          changes.push(describeCommittedChange(command,committed));
          return committed;
        }
      },{...callbacks,signal,onDelta:stream});
      return await finish(result);
    }catch(caught){
      const error=controller.signal.aborted&&controller.signal.reason instanceof DomainError?controller.signal.reason:caught;
      if(changes.length&&!(error instanceof DomainError&&error.code==='AI_CONSENT_REQUIRED')){
        try{return await recover(false);}catch{/* The journal remains available to a later retry. */}
      }
      try{await store.failChatTurn(userId,body.messageId,turn.leaseId);}catch{/* Do not hide the original failure if the database is unavailable. */}
      app.log.warn({errorType:error instanceof Error?error.name:'Unknown'},'Companion unavailable');
      throw error;
    }finally{release();}
  }
  const limit={rateLimit:{max:20,timeWindow:'1 minute'}};
  app.post('/v1/chat',{config:limit},async(request,reply)=>{
    const prepared=await prepare(request);
    if(prepared.completed)return prepared.completed;
    try{return await run(prepared.claimed!);}
    catch(error){const failure=chatFailure(error);if(failure.retryAfter)reply.header('Retry-After',String(failure.retryAfter));return reply.code(failure.status).send({error:{code:failure.code,message:failure.message,...(failure.resetAt?{resetAt:failure.resetAt}:{})}});}
  });
  app.post('/v1/chat/stream',{config:limit},async(request,reply)=>{
    const abort=new AbortController();
    // Observe disconnects even while authentication/claim waits for a database lock.
    const closed=()=>{if(!reply.raw.writableEnded)abort.abort();};
    reply.raw.on('close',closed);request.raw.on('aborted',closed);
    let prepared:Awaited<ReturnType<typeof prepare>>|undefined;
    let runStarted=false,streamStarted=false;
    let heartbeat:ReturnType<typeof setInterval>|undefined;
    const emit=(event:string,data:unknown)=>{if(!reply.raw.destroyed&&!reply.raw.writableEnded)reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);};
    try {
      // Authenticate, validate, and claim BEFORE opening a 200 event stream.
      prepared=await prepare(request);
      if(abort.signal.aborted||request.raw.aborted||reply.raw.destroyed){reply.hijack();return reply;}
      reply.hijack();
      for(const [name,value] of Object.entries(reply.getHeaders()))if(value!==undefined)reply.raw.setHeader(name,value);
      reply.raw.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store, no-transform',
        'Content-Encoding':'identity','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
      streamStarted=true;reply.raw.flushHeaders();
      heartbeat=setInterval(()=>{if(!reply.raw.destroyed&&!reply.raw.writableEnded)reply.raw.write(': keep-alive\n\n');},15000);
      if(prepared.completed)emit('complete',prepared.completed);
      else {
        emit('status',{phase:'thinking',label:'Thinking it through…'});
        runStarted=true;
        const response=await run(prepared.claimed!,{signal:abort.signal,onDelta:text=>emit('delta',{text}),onStatus:status=>emit('status',status)});
        emit('complete',response);
      }
    }catch(error){
      if(!reply.sent&&!reply.raw.headersSent&&!reply.raw.destroyed)throw error;
      if(streamStarted){const failure=chatFailure(error);emit('error',{code:failure.code,message:failure.message,...(failure.retryAfter?{retryAfter:failure.retryAfter}:{}),...(failure.resetAt?{resetAt:failure.resetAt}:{})});}
      else if(!reply.raw.destroyed)reply.raw.destroy();
    }finally{
      if(heartbeat)clearInterval(heartbeat);
      reply.raw.off('close',closed);request.raw.off('aborted',closed);
      if(prepared?.claimed&&!runStarted){
        const {userId,body,turn,release}=prepared.claimed;
        try{await store.failChatTurn(userId,body.messageId,turn.leaseId);}finally{release();}
      }
      if(streamStarted&&!reply.raw.destroyed&&!reply.raw.writableEnded)reply.raw.end();
    }
    return reply;
  });
  return {cancelUser(userId:string){controllers.get(userId)?.abort(new DomainError(403,'AI_CONSENT_REQUIRED','AI processing was turned off. Your saved records remain available.'));}};
}
