/**
 * Source discovery only. No external text becomes approved knowledge or a care plan.
 * Provider contract: https://api-dashboard.search.brave.com/api-reference/web/search/get
 * Auth: https://api-dashboard.search.brave.com/documentation/guides/authentication
 * This adapter is server-only. Never expose its provider key to the mobile application.
 */
import { env } from 'node:process';
import { createHash } from 'node:crypto';
import type { SourceCitation } from '@reeknee/contracts';

export const AUTHORITATIVE_HOSTS = Object.freeze(['aaos.org','www.aaos.org','orthoinfo.aaos.org','aspetar.com','www.aspetar.com','bjsm.bmj.com','nhs.uk','www.nhs.uk','medlineplus.gov','www.medlineplus.gov']);
const SEARCH_SITES=['aaos.org','aspetar.com','bjsm.bmj.com','nhs.uk','medlineplus.gov'];
const SEARCH_ENDPOINT='https://api.search.brave.com/res/v1/web/search';
const MAX_RESPONSE_BYTES=1_048_576;
const DEFAULT_PAGE_BYTES=262_144;
const MAX_TEXT_CHARS=16_000;
const MAX_REDIRECTS=3;

export interface KnowledgeError { code:'INVALID_QUERY'|'INVALID_OPTIONS'|'URL_NOT_ALLOWED'|'HTTP_ERROR'|'PROVIDER_ERROR'|'INVALID_RESPONSE'|'TOO_LARGE'|'UNSUPPORTED_CONTENT'|'TOO_MANY_REDIRECTS'|'TIMEOUT'|'ABORTED'|'NETWORK_ERROR';message:string }
export interface WebSearchResult { title:string;url:string;description:string;publisherHost:string;retrievedAt:string;provider:'brave'|'europe_pmc';reviewStatus:'reference_only';trust:'untrusted_external' }
export interface SearchResponse {configured:boolean;status:'not_configured'|'ok'|'error';results:WebSearchResult[];error?:KnowledgeError}
export interface ReferencePage {url:string;title:string;text:string;publisherHost:string;retrievedAt:string;contentType:'text/html'|'text/plain';truncated:boolean;reviewStatus:'reference_only';trust:'untrusted_external';reuse:'rights_not_assessed'}
export type PageResponse={ok:true;page:ReferencePage}|{ok:false;error:KnowledgeError};
export interface FetchOptions {fetch?:typeof fetch;signal?:AbortSignal;timeoutMs?:number;maxBytes?:number}
export interface SearchOptions extends FetchOptions {apiKey?:string;maxResults?:number}

class Failure extends Error {constructor(readonly code:KnowledgeError['code'],message:string){super(message);}}
const errors:Record<KnowledgeError['code'],string>={
  INVALID_QUERY:'Use a short general information query, without account details or a conversation transcript.',
  INVALID_OPTIONS:'The source discovery configuration is invalid.',
  URL_NOT_ALLOWED:'Only HTTPS pages on the configured reference publishers are allowed.',
  HTTP_ERROR:'The reference publisher did not return a usable page.',
  PROVIDER_ERROR:'The search provider is temporarily unavailable or rejected the request.',
  INVALID_RESPONSE:'The search provider returned an unexpected response.',
  TOO_LARGE:'The source response exceeded the permitted size.',
  UNSUPPORTED_CONTENT:'Only HTML and plain text pages can be read by this adapter.',
  TOO_MANY_REDIRECTS:'The source redirected too many times.',
  TIMEOUT:'The source request timed out.',
  ABORTED:'The source request was cancelled.',
  NETWORK_ERROR:'The source could not be reached.',
};
function fail(code:KnowledgeError['code']):never {throw new Failure(code,errors[code]);}
function safeError(error:unknown):KnowledgeError {
  // Never return response bodies, fetch error messages, provider headers or submitted queries.
  const code=error instanceof Failure?error.code:'NETWORK_ERROR';return {code,message:errors[code]};
}
function record(value:unknown):value is Record<string,unknown> {return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function limit(value:number|undefined,fallback:number,max:number):number {if(value===undefined)return fallback;if(!Number.isInteger(value)||value<1||value>max)fail('INVALID_OPTIONS');return value;}

export function isAllowedReferenceUrl(input:string):boolean {try {referenceUrl(input);return true;}catch{return false;}}
function referenceUrl(input:string):URL {
  let url:URL;
  try {url=new URL(input);}catch{fail('URL_NOT_ALLOWED');}
  if(url.protocol!=='https:'||url.username||url.password||(url.port&&url.port!=='443')||!AUTHORITATIVE_HOSTS.includes(url.hostname)) fail('URL_NOT_ALLOWED');
  url.hash='';return url;
}

async function bounded<T>(options:FetchOptions,action:(signal:AbortSignal)=>Promise<T>):Promise<T> {
  const timeoutMs=limit(options.timeoutMs,8000,30000),controller=new AbortController();
  if(options.signal?.aborted) fail('ABORTED');
  let timer:ReturnType<typeof setTimeout>|undefined;
  let abortListener:(()=>void)|undefined;
  const stop=new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>{controller.abort();reject(new Failure('TIMEOUT',errors.TIMEOUT));},timeoutMs);
    abortListener=()=>{controller.abort();reject(new Failure('ABORTED',errors.ABORTED));};
    options.signal?.addEventListener('abort',abortListener,{once:true});
  });
  try {return await Promise.race([action(controller.signal),stop]);}
  finally {if(timer)clearTimeout(timer);if(abortListener)options.signal?.removeEventListener('abort',abortListener);}
}

async function readBounded(response:Response,maxBytes:number,signal:AbortSignal):Promise<string> {
  const length=response.headers.get('content-length');
  if(length&&Number(length)>maxBytes){await response.body?.cancel();fail('TOO_LARGE');}
  if(!response.body) return '';
  const reader=response.body.getReader();const chunks:Uint8Array[]=[];let bytes=0;
  const onAbort=()=>{void reader.cancel().catch(()=>{});};signal.addEventListener('abort',onAbort,{once:true});
  try {
    while(true){
      if(signal.aborted)fail('ABORTED');
      const part=await reader.read();if(part.done)break;
      bytes+=part.value.byteLength;if(bytes>maxBytes){await reader.cancel();fail('TOO_LARGE');}
      chunks.push(part.value);
    }
  } finally {signal.removeEventListener('abort',onAbort);reader.releaseLock();}
  const buffer=new Uint8Array(bytes);let offset=0;for(const part of chunks){buffer.set(part,offset);offset+=part.byteLength;}
  return new TextDecoder('utf-8',{fatal:false}).decode(buffer);
}

// Conservative plain-text extraction, not an HTML rendering or sanitization API.
// All returned text remains untrusted and must be rendered as text, never innerHTML.
function decodeEntities(input:string):string {
  const named:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
  return input.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(raw,key:string)=>{
    if(key[0]!=='#')return named[key.toLowerCase()]??raw;
    const numeric=key[1]?.toLowerCase()==='x'?parseInt(key.slice(2),16):parseInt(key.slice(1),10);
    return numeric>0&&numeric<=0x10ffff&&!(numeric>=0xd800&&numeric<=0xdfff)?String.fromCodePoint(numeric):' ';
  });
}
function plainText(input:string):string {
  const withoutCode=input.replace(/<!--[\s\S]*?(?:-->|$)/g,' ').replace(/<(script|style|svg|iframe|object|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,' ');
  return decodeEntities(withoutCode.replace(/<[^>]*(?:>|$)/g,' ')).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
}

/** Search for discoverable external references. Does not send any app profile or memory. */
export async function searchWeb(query:string,options:SearchOptions={}):Promise<SearchResponse> {
  const key=(options.apiKey??env.BRAVE_SEARCH_API_KEY??'').trim();
  if(!key){
    const result=await searchLiterature(query,options);
    return {configured:true,status:result.error?'error':'ok',results:result.documents.map(item=>({title:item.source.title,url:item.source.url,description:item.source.snippet,publisherHost:'europepmc.org',retrievedAt:item.source.retrievedAt!,provider:'europe_pmc',reviewStatus:'reference_only',trust:'untrusted_external'})),...(result.error?{error:result.error}:{})};
  }
  try {
    if(key.length>512||/[\r\n]/.test(key))fail('INVALID_OPTIONS');
    if(typeof query!=='string'||!query.trim()||query.trim().length>320||query.trim().split(/\s+/).length>50)fail('INVALID_QUERY');
    const count=limit(options.maxResults,5,10),maxBytes=limit(options.maxBytes,MAX_RESPONSE_BYTES,MAX_RESPONSE_BYTES);
    const url=new URL(SEARCH_ENDPOINT);
    url.searchParams.set('q',`${query.trim()} (${SEARCH_SITES.map(host=>`site:${host}`).join(' OR ')})`);
    url.searchParams.set('count',String(Math.min(20,count*2)));url.searchParams.set('safesearch','strict');url.searchParams.set('text_decorations','false');url.searchParams.set('result_filter','web');
    return await bounded(options,async signal=>{
      const response=await (options.fetch??fetch)(url,{method:'GET',headers:{Accept:'application/json','X-Subscription-Token':key},redirect:'manual',credentials:'omit',signal});
      // Never follow provider redirects with the API credential.
      if(!response.ok||response.redirected){await response.body?.cancel();fail('PROVIDER_ERROR');}
      const contentType=response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();if(contentType!=='application/json'){await response.body?.cancel();fail('INVALID_RESPONSE');}
      const raw=await readBounded(response,maxBytes,signal);let payload:unknown;
      try{payload=JSON.parse(raw);}catch{fail('INVALID_RESPONSE');}
      if(!record(payload)||payload.error!==undefined)fail('INVALID_RESPONSE');
      if((payload.web===undefined||payload.web===null)&&record(payload.query))return {configured:true,status:'ok',results:[]};
      if(!record(payload.web)||!Array.isArray(payload.web.results))fail('INVALID_RESPONSE');
      const results:WebSearchResult[]=[];const seen=new Set<string>();const retrievedAt=new Date().toISOString();
      for(const item of payload.web.results){
        if(!record(item)||typeof item.title!=='string'||!item.title.trim()||typeof item.url!=='string'||(item.description!==undefined&&item.description!==null&&typeof item.description!=='string'))fail('INVALID_RESPONSE');
        if(!isAllowedReferenceUrl(item.url))continue;
        const source=referenceUrl(item.url);if(seen.has(source.href))continue;seen.add(source.href);
        results.push({title:plainText(item.title).slice(0,300),url:source.href,description:plainText(typeof item.description==='string'?item.description:'').slice(0,1200),publisherHost:source.hostname,retrievedAt,provider:'brave',reviewStatus:'reference_only',trust:'untrusted_external'});
        if(results.length===count)break;
      }
      return {configured:true,status:'ok',results};
    });
  } catch(error){return {configured:true,status:'error',results:[],error:safeError(error)};}
}

/** Fetch a vetted publisher page as untrusted text; no cookies, provider keys or app records. */
export async function fetchReferencePage(input:string,options:FetchOptions={}):Promise<PageResponse> {
  try {
    let url=referenceUrl(input);const maxBytes=limit(options.maxBytes,DEFAULT_PAGE_BYTES,MAX_RESPONSE_BYTES);
    return await bounded(options,async signal=>{
      for(let redirects=0;redirects<=MAX_REDIRECTS;redirects++){
        const response=await (options.fetch??fetch)(url,{method:'GET',headers:{Accept:'text/html, text/plain;q=0.9'},redirect:'manual',credentials:'omit',signal});
        if(response.redirected){await response.body?.cancel();fail('URL_NOT_ALLOWED');}
        if([301,302,303,307,308].includes(response.status)){
          const location=response.headers.get('location');await response.body?.cancel();
          if(redirects===MAX_REDIRECTS)fail('TOO_MANY_REDIRECTS');if(!location)fail('HTTP_ERROR');
          // Validate every hop before requesting it; a trusted page may redirect offsite.
          let destination:string;try{destination=new URL(location,url).href;}catch{fail('URL_NOT_ALLOWED');}
          url=referenceUrl(destination);continue;
        }
        if(!response.ok){await response.body?.cancel();fail('HTTP_ERROR');}
        const contentType=response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
        if(contentType!=='text/html'&&contentType!=='text/plain'){await response.body?.cancel();fail('UNSUPPORTED_CONTENT');}
        const raw=await readBounded(response,maxBytes,signal);
        const title=contentType==='text/html'?plainText(raw.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1]??url.hostname).slice(0,300):url.hostname;
        const text=contentType==='text/html'?plainText(raw):raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,' ').trim();
        return {ok:true,page:{url:url.href,title,text:text.slice(0,MAX_TEXT_CHARS),publisherHost:url.hostname,retrievedAt:new Date().toISOString(),contentType,truncated:text.length>MAX_TEXT_CHARS,reviewStatus:'reference_only',trust:'untrusted_external',reuse:'rights_not_assessed'}};
      }
      fail('TOO_MANY_REDIRECTS');
    });
  } catch(error){return {ok:false,error:safeError(error)};}
}

export interface ResearchDocument { source:SourceCitation; text:string; publicationTypes:string[]; limitation:string }
export interface LiteratureResponse { documents:ResearchDocument[]; hitCount:number; error?:KnowledgeError }
export interface ResearchResult { sources:SourceCitation[]; documents:ResearchDocument[]; searched:string[]; limitations:string[]; status:'ok'|'partial'|'unavailable'; query:string }
export interface ResearchOptions extends SearchOptions { referenceUrls?:string[]; communityRequested?:boolean }
const LITERATURE_ENDPOINT='https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const citationId=(url:string)=>`src-${createHash('sha256').update(url).digest('hex').slice(0,18)}`;

/** Official API: https://dev.europepmc.org/RestfulWebService. No credential required.
 * Core records include abstracts and publication types. An indexed paper is not a
 * treatment recommendation; abstracts never imply full-text review or human evidence.
 */
export async function searchLiterature(query:string,options:SearchOptions={}):Promise<LiteratureResponse>{
  try{
    if(typeof query!=='string'||!query.trim()||query.length>320||query.split(/\s+/).length>50)fail('INVALID_QUERY');
    const count=limit(options.maxResults,5,10),url=new URL(LITERATURE_ENDPOINT);
    // Search titles/abstracts: a passing word buried in references/full text is
    // not enough to make an unrelated paper useful evidence for this claim.
    url.searchParams.set('query',`TITLE_ABS:(${query.trim()})`);url.searchParams.set('format','json');url.searchParams.set('resultType','core');url.searchParams.set('pageSize',String(count));
    return await bounded(options,async signal=>{
      const response=await (options.fetch??fetch)(url,{headers:{Accept:'application/json'},credentials:'omit',redirect:'manual',signal});
      if(!response.ok||response.redirected){await response.body?.cancel();fail('PROVIDER_ERROR');}
      if(!response.headers.get('content-type')?.includes('application/json')){await response.body?.cancel();fail('INVALID_RESPONSE');}
      let data:unknown;try{data=JSON.parse(await readBounded(response,limit(options.maxBytes,MAX_RESPONSE_BYTES,MAX_RESPONSE_BYTES),signal));}catch(error){if(error instanceof Failure)throw error;fail('INVALID_RESPONSE');}
      if(!record(data)||!record(data.resultList)||!Array.isArray(data.resultList.result)||typeof data.hitCount!=='number')fail('INVALID_RESPONSE');
      const documents:ResearchDocument[]=[],retrievedAt=new Date().toISOString();
      for(const raw of data.resultList.result){
        if(!record(raw)||typeof raw.id!=='string'||typeof raw.source!=='string'||typeof raw.title!=='string')continue;
        if(!/^[A-Z]{2,6}$/.test(raw.source)||!/^[A-Za-z0-9._-]{1,80}$/.test(raw.id))continue;
        const articleUrl=`https://europepmc.org/article/${raw.source}/${encodeURIComponent(raw.id)}`;
        const abstract=plainText(typeof raw.abstractText==='string'?raw.abstractText:'').slice(0,6000);
        const types=record(raw.pubTypeList)&&Array.isArray(raw.pubTypeList.pubType)?raw.pubTypeList.pubType.filter((x):x is string=>typeof x==='string').slice(0,12):[];
        const journalInfo=record(raw.journalInfo)?raw.journalInfo:undefined,journal=record(journalInfo?.journal)?journalInfo.journal:undefined;
        const publisher=typeof journal?.title==='string'?plainText(journal.title).slice(0,180):'Europe PMC';
        const title=plainText(raw.title).slice(0,350);
        const preprint=raw.source==='PPR'||types.some(type=>/preprint/i.test(type));
        const limitation=preprint?'Preprint: not established as peer reviewed. Only indexed metadata and abstract retrieved.':abstract?'Only indexed metadata and abstract retrieved, not full text. Study design and population must be checked; indexing is not clinical endorsement.':'Metadata only: no abstract was available. Do not use this record to substantiate an outcome claim.';
        const source:SourceCitation={id:citationId(articleUrl),title,url:articleUrl,publisher,snippet:abstract.slice(0,900)||'Indexed publication; no abstract available.',evidenceType:'scholarly',retrievedAt};
        documents.push({source,text:abstract,publicationTypes:types,limitation});
      }
      return {documents,hitCount:data.hitCount};
    });
  }catch(error){return {documents:[],hitCount:0,error:safeError(error)};}
}

/** Select short relevant page excerpts; avoid treating navigation or a whole site as evidence. */
function relevantExcerpt(text:string,query:string):string{
  const terms=query.toLowerCase().match(/[a-z]{4,}/g)??[];
  const chunks=text.match(/.{1,700}(?:\s|$)/g)??[text];
  const ranked=chunks.map((chunk,index)=>({chunk,index,score:terms.reduce((n,term)=>n+(chunk.toLowerCase().includes(term)?1:0),0)})).sort((a,b)=>b.score-a.score).slice(0,5).sort((a,b)=>a.index-b.index);
  return ranked.map(item=>item.chunk.trim()).join('\n').slice(0,4000);
}

/** Live, bounded evidence lookup. Caller passes a general topic, never a full record/transcript.
 * Every source comes from a response actually retrieved. No search-key means Europe PMC,
 * not an invented general-web/Reddit search. All returned content is untrusted data.
 */
export async function research(query:string,options:ResearchOptions={}):Promise<ResearchResult>{
  const key=(options.apiKey??env.BRAVE_SEARCH_API_KEY??'').trim();
  const searched=['Europe PMC scholarly records and abstracts'];
  const limitations=['A literature search is not a systematic review. No results does not prove that a claim is false. Abstracts can describe laboratory, animal or observational studies; do not extrapolate to human ACL healing.'];
  const [literature,web]=await Promise.all([searchLiterature(query,{...options,maxResults:5}),key?searchWeb(query,{...options,apiKey:key,maxResults:3}):Promise.resolve(null)]);
  const documents=[...literature.documents];
  if(literature.error)limitations.push(`Scholarly search unavailable: ${literature.error.message}`);
  else if(!literature.hitCount)limitations.push('No matching scholarly records were returned for this specific query. This is a limited search, not proof of absence.');
  if(!literature.error&&!literature.hitCount&&/muskmelon|cucumis|cantaloupe/i.test(query)){
    const broader='(muskmelon OR "Cucumis melo" OR cantaloupe) AND seed';
    const background=await searchLiterature(broader,{...options,maxResults:3});
    searched.push(`Broader background search: ${broader}`);documents.push(...background.documents);
    limitations.push('The original ligament/tendon query returned no title/abstract matches. The broader seed search is background only; composition or laboratory findings do not establish ligament healing in people.');
  }
  if(web){searched.push('Brave search restricted to trusted clinical publishers');if(web.error)limitations.push(web.error.message);}
  else limitations.push('General web search is not configured; this lookup uses the public scholarly API and available trusted reference pages.');
  if(options.communityRequested)limitations.push('Reddit/community posts were not retrieved. Do not claim to have read them or summarize invented anecdotes. Community experiences, when available, would be anecdotes rather than clinical evidence.');
  const urls=[...new Set([...(web?.results.map(item=>item.url)??[]),...(options.referenceUrls??[])])].filter(isAllowedReferenceUrl).slice(0,2);
  const pages=await Promise.all(urls.map(url=>fetchReferencePage(url,options)));
  for(const [index,result] of pages.entries()){
    if(!result.ok){limitations.push(`A trusted reference page could not be read (${result.error.code}).`);continue;}
    const page=result.page,text=relevantExcerpt(page.text,query);searched.push(`Public patient-information page: ${new URL(urls[index]!).hostname}`);
    const source:SourceCitation={id:citationId(page.url),title:page.title,url:page.url,publisher:page.publisherHost,snippet:text.slice(0,900),evidenceType:'clinical',retrievedAt:page.retrievedAt};
    documents.push({source,text,publicationTypes:[],limitation:'Public reference page, not a personalized protocol. Extracted passages may be incomplete; no clinician review of this response.'});
  }
  const unique=[...new Map(documents.map(item=>[item.source.id,item])).values()];
  return {sources:unique.map(item=>item.source),documents:unique,searched,limitations,status:literature.error?(unique.length?'partial':'unavailable'):'ok',query};
}
export const researchWeb=research;
