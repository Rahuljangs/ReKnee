/**
 * Source discovery only. No external text becomes approved knowledge or a care plan.
 * Provider contract: https://api-dashboard.search.brave.com/api-reference/web/search/get
 * Auth: https://api-dashboard.search.brave.com/documentation/guides/authentication
 * This adapter is server-only. Never expose its provider key to the mobile application.
 */
import { env } from 'node:process';

export const AUTHORITATIVE_HOSTS = Object.freeze(['aaos.org','www.aaos.org','orthoinfo.aaos.org','aspetar.com','www.aspetar.com','bjsm.bmj.com','nhs.uk','www.nhs.uk','medlineplus.gov','www.medlineplus.gov']);
const SEARCH_SITES=['aaos.org','aspetar.com','bjsm.bmj.com','nhs.uk','medlineplus.gov'];
const SEARCH_ENDPOINT='https://api.search.brave.com/res/v1/web/search';
const MAX_RESPONSE_BYTES=1_048_576;
const DEFAULT_PAGE_BYTES=262_144;
const MAX_TEXT_CHARS=16_000;
const MAX_REDIRECTS=3;

export interface KnowledgeError { code:'INVALID_QUERY'|'INVALID_OPTIONS'|'URL_NOT_ALLOWED'|'HTTP_ERROR'|'PROVIDER_ERROR'|'INVALID_RESPONSE'|'TOO_LARGE'|'UNSUPPORTED_CONTENT'|'TOO_MANY_REDIRECTS'|'TIMEOUT'|'ABORTED'|'NETWORK_ERROR';message:string }
export interface WebSearchResult { title:string;url:string;description:string;publisherHost:string;retrievedAt:string;provider:'brave';reviewStatus:'reference_only';trust:'untrusted_external' }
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
  if(!key)return {configured:false,status:'not_configured',results:[]};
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
