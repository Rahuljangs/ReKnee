import assert from 'node:assert/strict';
import {test} from 'node:test';
import {research,searchLiterature} from '../src/index.ts';
const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}});
const record={id:'123',source:'MED',title:'Composition of melon seeds',abstractText:'<p>Laboratory analysis measured composition, not clinical healing.</p>',pubTypeList:{pubType:['Journal Article']},journalInfo:{journal:{title:'Example research journal'}}};
test('scholarly citations retain actual metadata, abstract limits and stable source identity',async()=>{
  const fetcher:typeof fetch=async(input,init)=>{const url=new URL(String(input));assert.equal(url.hostname,'www.ebi.ac.uk');assert.match(url.searchParams.get('query')!,/^TITLE_ABS:/);assert.equal(init?.redirect,'manual');assert.equal(new Headers(init?.headers).get('authorization'),null);return json({hitCount:1,resultList:{result:[record]}});};
  const first=await searchLiterature('melon seed',{fetch:fetcher}),second=await searchLiterature('melon seed',{fetch:fetcher});
  assert.equal(first.documents[0]?.source.id,second.documents[0]?.source.id);assert.equal(first.documents[0]?.source.url,'https://europepmc.org/article/MED/123');
  assert.equal(first.documents[0]?.source.evidenceType,'scholarly');assert.doesNotMatch(first.documents[0]!.text,/<p>/);assert.match(first.documents[0]!.limitation,/not full text/);
});
test('claim-specific empty results broaden transparently and never invent community retrieval',async()=>{
  const queries:string[]=[];
  const result=await research('(muskmelon OR "Cucumis melo") AND seed AND ligament',{apiKey:'',communityRequested:true,fetch:async input=>{const query=new URL(String(input)).searchParams.get('query')!;queries.push(query);return json({hitCount:query.includes('ligament')?0:1,resultList:{result:query.includes('ligament')?[]:[record]}});}});
  assert.equal(queries.length,2);assert.equal(result.sources.length,1);assert.match(result.limitations.join(' '),/background only|do not establish ligament/);assert.match(result.limitations.join(' '),/posts were not retrieved/);assert.ok(result.sources.every(source=>source.evidenceType!=='community'));
});
test('publisher content is retrieved before it becomes a source and offsite pages are never fetched',async()=>{
  const visited:string[]=[];
  const result=await research('ACL rehabilitation',{apiKey:'',referenceUrls:['https://www.nhs.uk/conditions/acl/','https://evil.example/secret'],fetch:async input=>{
    const url=new URL(String(input));visited.push(url.hostname);if(url.hostname==='www.ebi.ac.uk')return json({hitCount:0,resultList:{result:[]}});
    return new Response('<title>Patient information</title><p>ACL rehabilitation follows individual care instructions.</p>',{headers:{'content-type':'text/html'}});
  }});
  assert.deepEqual(visited,['www.ebi.ac.uk','www.nhs.uk']);assert.equal(result.sources[0]?.evidenceType,'clinical');assert.ok(result.sources[0]?.retrievedAt);assert.match(result.documents[0]!.text,/individual care instructions/);
});
test('malformed and timed-out scholarly responses remain unavailable, not fabricated evidence',async()=>{
  const malformed=await searchLiterature('ACL',{fetch:async()=>json({unexpected:'private payload'})});assert.equal(malformed.error?.code,'INVALID_RESPONSE');assert.deepEqual(malformed.documents,[]);
  const timed=await research('ACL',{apiKey:'',timeoutMs:5,fetch:async()=>await new Promise<Response>(()=>{})});assert.equal(timed.status,'unavailable');assert.deepEqual(timed.sources,[]);
});
