import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {authRandom,authHash,authBase64url} from '../src/auth-core.mjs';
import {ownerAuthRoute,ownerIdentity,ownerAuthConfig,ownerAuthTables} from '../src/owner-auth.mjs';

class D1 {
  constructor(){this.db=new DatabaseSync(':memory:');}
  prepare(sql){
    const db=this.db;
    const build=(args=[])=>({bind:(...values)=>build(values),first:async()=>db.prepare(sql).get(...args) || null,
      run:async()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}}),all:async()=>({results:db.prepare(sql).all(...args)})});
    return build();
  }
  async batch(statements){this.db.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());this.db.exec('COMMIT');return results;}catch(error){this.db.exec('ROLLBACK');throw error;}}
}
const origin='https://fixture.example.test';
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},true,['sign','verify']);
const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'access-fixture'};
globalThis.fetch=async url=>{assert.equal(url,ownerAuthConfig.issuer+'/cdn-cgi/access/certs');return Response.json({keys:[jwk]});};
async function assertion(overrides={}) {
  const now=Math.floor(Date.now()/1000);
  const header=authBase64url(new TextEncoder().encode(JSON.stringify({alg:'RS256',kid:jwk.kid})));
  const body=authBase64url(new TextEncoder().encode(JSON.stringify({iss:ownerAuthConfig.issuer,aud:[ownerAuthConfig.audience],sub:'fixture-owner',email:ownerAuthConfig.allowedEmail,iat:now,exp:now+1800,...overrides})));
  return header+'.'+body+'.'+authBase64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(header+'.'+body)));
}
function post(path,body,cookie){return new Request(origin+'/p2/api/'+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)});}
async function begin(db) {
  const verifier=authRandom();const response=await ownerAuthRoute(post('auth/start',{challenge:await authHash(verifier)}),{P2_DB:db});
  assert.equal(response.status,200);return {...await response.json(),verifier};
}
async function verified(db) {
  const flow=await begin(db);
  const response=await ownerAuthRoute(new Request(flow.url,{headers:{'Cf-Access-Jwt-Assertion':await assertion()}}),{P2_DB:db});
  assert.equal(response.status,200);
  const html=await response.text();flow.grant=JSON.parse(html.match(/const data=(\{.*?\});/)[1]).grant;
  return flow;
}
async function approved(db){const flow=await verified(db);assert.equal((await ownerAuthRoute(post('auth/approve',flow),{P2_DB:db})).status,200);return flow;}

test('an actual signed callback exchanges a one-use PKCE-bound grant for a hashed server session',async()=>{
  const db=new D1(),flow=await approved(db);
  const response=await ownerAuthRoute(post('auth/finish',flow),{P2_DB:db});assert.equal(response.status,200);
  const cookie=response.headers.get('Set-Cookie').split(';')[0];
  const identity=await ownerIdentity(new Request(origin,{headers:{Cookie:cookie}}),db);assert.equal(identity.email,ownerAuthConfig.allowedEmail);
  assert.notEqual(db.db.prepare('SELECT id FROM owner_sessions').get().id,cookie.split('=')[1]);
  assert.equal((await ownerAuthRoute(post('auth/finish',flow),{P2_DB:db})).status,401);
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM owner_sessions').get().n,1);
});
test('wrong proof and wrong grant cannot consume a valid pending login',async()=>{
  const db=new D1(),flow=await verified(db);
  for(const change of [{verifier:authRandom()},{grant:authRandom()}])assert.equal((await ownerAuthRoute(post('auth/approve',{...flow,...change}),{P2_DB:db})).status,401);
  assert.equal((await ownerAuthRoute(post('auth/finish',flow),{P2_DB:db})).status,425);
  assert.equal((await ownerAuthRoute(post('auth/approve',flow),{P2_DB:db})).status,200);
  assert.equal((await ownerAuthRoute(post('auth/finish',flow),{P2_DB:db})).status,200);
});
test('a callback without a signed Access assertion or from a different owner is rejected',async()=>{
  const db=new D1(),flow=await begin(db);
  assert.equal((await ownerAuthRoute(new Request(flow.url),{P2_DB:db})).status,401);
  assert.equal((await ownerAuthRoute(new Request(flow.url,{headers:{'Cf-Access-Jwt-Assertion':await assertion({email:'another@example.test'})}}),{P2_DB:db})).status,401);
  assert.equal(db.db.prepare('SELECT state FROM owner_tickets').get().state,'pending');
});
test('logout deletes the server session and the old cookie can no longer authorize',async()=>{
  const db=new D1(),flow=await approved(db);
  const response=await ownerAuthRoute(post('auth/finish',flow),{P2_DB:db});const cookie=response.headers.get('Set-Cookie').split(';')[0];
  assert.ok(await ownerIdentity(new Request(origin,{headers:{Cookie:cookie}}),db));
  assert.equal((await ownerAuthRoute(post('auth/logout',{},cookie),{P2_DB:db})).status,200);
  assert.equal(await ownerIdentity(new Request(origin,{headers:{Cookie:cookie}}),db),null);
});
test('expired login grants cannot create a session',async()=>{
  const db=new D1(),flow=await approved(db);db.db.prepare('UPDATE owner_tickets SET expires=?').run(Date.now()-1);
  assert.equal((await ownerAuthRoute(post('auth/finish',flow),{P2_DB:db})).status,401);
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM owner_sessions').get().n,0);
});
test('cross-site login exchange and invalid body shapes fail closed',async()=>{
  const db=new D1();await ownerAuthTables(db);
  assert.equal((await ownerAuthRoute(new Request(origin+'/p2/api/auth/start',{method:'POST',headers:{Origin:'https://attacker.test'},body:'{}'}),{P2_DB:db})).status,403);
  assert.equal((await ownerAuthRoute(post('auth/finish',{}),{P2_DB:db})).status,400);
});
