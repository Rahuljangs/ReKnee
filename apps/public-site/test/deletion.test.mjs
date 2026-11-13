import test from 'node:test';
import assert from 'node:assert/strict';
import {deleteOwnAccount,validatedApiOrigin} from '../public/assets/deletion.js';
const origin='https://api.reeknee.example';
const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});

test('deletion sends only the authenticated account confirmation to the fixed endpoint',async()=>{
  let calls=0;
  const result=await deleteOwnAccount({apiBaseUrl:origin,token:'synthetic-token',fetcher:async(url,options)=>{
    calls++;assert.equal(url,`${origin}/v1/account`);assert.equal(options.method,'DELETE');
    assert.deepEqual(JSON.parse(options.body),{confirm:'DELETE'});assert.equal(options.headers.Authorization,'Bearer synthetic-token');
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');return response({ok:true});
  }});
  assert.equal(calls,1);assert.deepEqual(result,{pendingProviderDeletion:false});
});
test('pending provider cleanup is not claimed complete',async()=>{
  assert.deepEqual(await deleteOwnAccount({apiBaseUrl:origin,token:'t',fetcher:async()=>response({ok:true,pendingProviderDeletion:true})}),{pendingProviderDeletion:true});
});
test('an HTTP success without explicit deletion confirmation is rejected',async()=>{
  await assert.rejects(deleteOwnAccount({apiBaseUrl:origin,token:'t',fetcher:async()=>response({})}),/did not confirm/);
});
test('untrusted API error text is never displayed',async()=>{
  await assert.rejects(deleteOwnAccount({apiBaseUrl:origin,token:'t',fetcher:async()=>response({error:{message:'secret or malicious text'}},500)}),error=>!error.message.includes('secret')&&/could not be confirmed/.test(error.message));
});
test('expired sign-in and rate limits explain retry without claiming deletion',async()=>{
  await assert.rejects(deleteOwnAccount({apiBaseUrl:origin,token:'t',fetcher:async()=>response({},401)}),/Sign in again/);
  await assert.rejects(deleteOwnAccount({apiBaseUrl:origin,token:'t',fetcher:async()=>response({},429)}),/Wait a moment/);
});
test('network interruption states ambiguous outcome instead of false failure',async()=>{
  await assert.rejects(deleteOwnAccount({apiBaseUrl:origin,token:'t',fetcher:async()=>{throw new Error('private network detail');}}),/may already have been removed/);
});
test('insecure, credentialed and path-bearing API URLs are rejected before network access',async()=>{
  for(const value of ['http://api.example','https://user:pass@api.example','https://api.example/path','https://api.example?q=x','https://api.example/#x','javascript:alert(1)'])assert.throws(()=>validatedApiOrigin(value));
  assert.equal(validatedApiOrigin('http://127.0.0.1:3100'),'http://127.0.0.1:3100');
  let calls=0;await assert.rejects(deleteOwnAccount({apiBaseUrl:'http://bad.example',token:'t',fetcher:async()=>{calls++;}}));assert.equal(calls,0);
});
test('missing token never initiates deletion',async()=>{
  let calls=0;await assert.rejects(deleteOwnAccount({apiBaseUrl:origin,token:'',fetcher:async()=>{calls++;}}),/Sign in again/);assert.equal(calls,0);
});
