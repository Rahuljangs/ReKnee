import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchReferencePage, isAllowedReferenceUrl, searchWeb } from '../src/index.ts';

function mock(handler:(input:URL,init?:RequestInit)=>Response|Promise<Response>):typeof fetch {
  return ((input:Parameters<typeof fetch>[0],init?:RequestInit)=>Promise.resolve(handler(new URL(String(input)),init))) as typeof fetch;
}
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const html=(value:string)=>new Response(value,{headers:{'content-type':'text/html; charset=utf-8'}});
const key='mock-provider-key-not-a-secret';

test('search without a paid key uses the credential-free scholarly API',async()=>{
  let calls=0;const result=await searchWeb('ACL education',{apiKey:'',fetch:mock((url,init)=>{calls++;assert.equal(url.origin,'https://www.ebi.ac.uk');assert.equal(url.searchParams.get('resultType'),'core');assert.equal(new Headers(init?.headers).get('authorization'),null);return json({hitCount:0,resultList:{result:[]}});})});
  assert.deepEqual(result,{configured:true,status:'ok',results:[]});assert.equal(calls,1);
});

test('Brave query uses server credentials and accepts only exact approved publishers',async()=>{
  const result=await searchWeb('ACL graft questions',{apiKey:key,maxResults:4,fetch:mock((url,init)=>{
    assert.equal(url.origin,'https://api.search.brave.com');assert.equal(url.pathname,'/res/v1/web/search');assert.match(url.searchParams.get('q')!,/site:aaos.org/);assert.equal(url.searchParams.get('safesearch'),'strict');
    assert.equal(new Headers(init!.headers).get('X-Subscription-Token'),key);assert.equal(init!.redirect,'manual');assert.equal(init!.credentials,'omit');
    return json({web:{results:[
      {title:'<strong>ACL education</strong>',url:'https://orthoinfo.aaos.org/topic#fragment',description:'A &amp; B'},
      {title:'Duplicate',url:'https://orthoinfo.aaos.org/topic',description:''},
      {title:'Look-alike host',url:'https://aaos.org.evil.example/topic',description:'bad'},
      {title:'Unknown subdomain',url:'https://unlisted.nhs.uk/topic',description:'bad'},
      {title:'Credential URL',url:'https://secret@www.nhs.uk/topic',description:'bad'},
      {title:'General patient guide',url:'https://medlineplus.gov/guide',description:null},
    ]}});
  })});
  assert.equal(result.status,'ok');assert.equal(result.results.length,2);assert.equal(result.results[0]!.title,'ACL education');assert.equal(result.results[0]!.description,'A & B');assert.equal(result.results[0]!.url,'https://orthoinfo.aaos.org/topic');
  assert.ok(result.results.every(item=>item.trust==='untrusted_external'&&item.reviewStatus==='reference_only'));
});

test('bad query and malformed provider schema fail without echoing input',async()=>{
  const badQuery=await searchWeb(' '.repeat(3),{apiKey:key,fetch:mock(()=>{throw new Error('No network');})});assert.equal(badQuery.error?.code,'INVALID_QUERY');
  for(const value of [{},{web:{results:'wrong'}},{web:{results:[{title:'Title',url:17}]}},{web:{results:[{title:'Title',url:'https://www.nhs.uk',description:{secret:key}}]}}]){
    const result=await searchWeb('ACL',{apiKey:key,fetch:mock(()=>json(value))});assert.equal(result.status,'error');assert.equal(result.error?.code,'INVALID_RESPONSE');assert.ok(!JSON.stringify(result).includes(key));
  }
  const noResults=await searchWeb('ACL',{apiKey:key,fetch:mock(()=>json({query:{original:'ACL'},web:null}))});assert.equal(noResults.status,'ok');assert.deepEqual(noResults.results,[]);
});

test('provider errors and thrown network exceptions never expose key or response bodies',async()=>{
  const failure=await searchWeb('ACL',{apiKey:key,fetch:mock(()=>json({error:{message:`rejected ${key}`}},401))});assert.equal(failure.error?.code,'PROVIDER_ERROR');assert.ok(!JSON.stringify(failure).includes(key));
  const thrown=await searchWeb('ACL',{apiKey:key,fetch:mock(()=>{throw new Error(`URL included sensitive credentials ${key}`);})});assert.equal(thrown.error?.code,'NETWORK_ERROR');assert.ok(!JSON.stringify(thrown).includes(key));
  let calls=0;const redirected=await searchWeb('ACL',{apiKey:key,fetch:mock(()=>{calls++;return new Response(null,{status:302,headers:{location:'https://evil.example'}});})});assert.equal(redirected.error?.code,'PROVIDER_ERROR');assert.equal(calls,1);
});

test('source URL validation rejects unsafe scheme, credentials, ports, IPs and deceptive hosts',async()=>{
  const unsafe=['http://www.nhs.uk/a','https://user:password@www.nhs.uk/a','https://www.nhs.uk:444/a','https://127.0.0.1/a','https://www.nhs.uk.evil.example/a','https://unlisted.nhs.uk/a','file:///etc/passwd','data:text/plain,hello','https://www.nhs.uk./a'];
  for(const url of unsafe){assert.equal(isAllowedReferenceUrl(url),false);const result=await fetchReferencePage(url,{fetch:mock(()=>{throw new Error('Must not fetch');})});assert.equal(result.ok,false);if(!result.ok)assert.equal(result.error.code,'URL_NOT_ALLOWED');}
  assert.equal(isAllowedReferenceUrl('https://www.nhs.uk:443/conditions/'),true);
});

test('page fetching follows only validated redirects and never sends the search key',async()=>{
  const visited:string[]=[];
  const result=await fetchReferencePage('https://www.nhs.uk/old',{fetch:mock((url,init)=>{
    visited.push(url.href);assert.equal(new Headers(init!.headers).get('x-subscription-token'),null);assert.equal(init!.credentials,'omit');assert.equal(init!.redirect,'manual');
    if(visited.length===1)return new Response(null,{status:302,headers:{location:'/new'}});
    return html('<html><head><title>ACL &amp; recovery</title><style>.hidden{color:red}</style></head><body><script>stealSecret()</script><h1>ACL recovery</h1><p>Prepare questions.</p><!-- hidden note --><iframe>hidden</iframe></body></html>');
  })});
  assert.equal(result.ok,true);if(!result.ok)throw new Error('Expected page');assert.equal(result.page.url,'https://www.nhs.uk/new');assert.equal(result.page.title,'ACL & recovery');assert.match(result.page.text,/Prepare questions/);assert.doesNotMatch(result.page.text,/stealSecret|hidden|<script|<h1/);assert.equal(result.page.reviewStatus,'reference_only');assert.equal(result.page.reuse,'rights_not_assessed');assert.equal(visited.length,2);
  let badCalls=0;const offsite=await fetchReferencePage('https://www.nhs.uk/redirect',{fetch:mock(()=>{badCalls++;return new Response(null,{status:302,headers:{location:'https://evil.example/collect'}});})});assert.equal(offsite.ok,false);if(!offsite.ok)assert.equal(offsite.error.code,'URL_NOT_ALLOWED');assert.equal(badCalls,1);
});

test('redirect loops, unsupported files and publisher failures return controlled errors',async()=>{
  let loops=0;const loop=await fetchReferencePage('https://www.nhs.uk/loop',{fetch:mock(()=>{loops++;return new Response(null,{status:302,headers:{location:'/loop'}});})});assert.equal(loop.ok,false);if(!loop.ok)assert.equal(loop.error.code,'TOO_MANY_REDIRECTS');assert.equal(loops,4);
  const pdf=await fetchReferencePage('https://orthoinfo.aaos.org/guide.pdf',{fetch:mock(()=>new Response('binary',{headers:{'content-type':'application/pdf'}}))});assert.equal(pdf.ok,false);if(!pdf.ok)assert.equal(pdf.error.code,'UNSUPPORTED_CONTENT');
  const unavailable=await fetchReferencePage('https://www.nhs.uk/a',{fetch:mock(()=>new Response(`private provider payload ${key}`,{status:503}))});assert.equal(unavailable.ok,false);assert.ok(!JSON.stringify(unavailable).includes(key));
});

test('streamed bytes are bounded even without a content-length header',async()=>{
  const result=await fetchReferencePage('https://www.nhs.uk/large',{maxBytes:100,fetch:mock(()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('a'.repeat(60)));controller.enqueue(new TextEncoder().encode('b'.repeat(60)));controller.close();}}),{headers:{'content-type':'text/plain'}}))});
  assert.equal(result.ok,false);if(!result.ok)assert.equal(result.error.code,'TOO_LARGE');
  const advertised=await fetchReferencePage('https://www.nhs.uk/large',{maxBytes:100,fetch:mock(()=>new Response('a',{headers:{'content-type':'text/html','content-length':'1000'}}))});assert.equal(advertised.ok,false);if(!advertised.ok)assert.equal(advertised.error.code,'TOO_LARGE');
  const search=await searchWeb('ACL',{apiKey:key,maxBytes:20,fetch:mock(()=>json({web:{results:[]}}))});assert.equal(search.error?.code,'TOO_LARGE');
});

test('timeouts and caller cancellation bound hung requests without exposing errors',async()=>{
  const never=mock(()=>new Promise<Response>(()=>{}));
  const result=await fetchReferencePage('https://www.nhs.uk/hung',{fetch:never,timeoutMs:5});assert.equal(result.ok,false);if(!result.ok)assert.equal(result.error.code,'TIMEOUT');
  const controller=new AbortController();controller.abort();const cancelled=await searchWeb('ACL',{apiKey:key,signal:controller.signal,fetch:mock(()=>{throw new Error('No fetch');})});assert.equal(cancelled.error?.code,'ABORTED');
});

test('page text is explicitly bounded and never represented as approved knowledge',async()=>{
  const result=await fetchReferencePage('https://www.nhs.uk/long',{fetch:mock(()=>html(`<title>Guide</title><p>${'Read this general information. '.repeat(1000)}</p>`))});assert.equal(result.ok,true);if(!result.ok)throw new Error('Expected page');assert.equal(result.page.text.length,16000);assert.equal(result.page.truncated,true);assert.equal(result.page.trust,'untrusted_external');
});
