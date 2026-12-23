import {test} from 'node:test';
import assert from 'node:assert/strict';
import {authBase64url,authHash,authRandom,verifyOwnerToken,authCookie,authSameOrigin,authSessionValid} from '../src/auth-core.mjs';

const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},true,['sign','verify']);
const key={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'fixture-only'};
const config={issuer:'https://identity.example.test',audience:'fixture-client',allowedEmail:'owner@example.test',keys:[key],nonce:'fixture-nonce',requireVerifiedEmail:true,now:1000};
const baseline={iss:config.issuer,aud:config.audience,sub:'fixture-user',email:config.allowedEmail,email_verified:true,nonce:config.nonce,iat:900,exp:1200};
async function token(claims={},header={}) {
  const a=authBase64url(new TextEncoder().encode(JSON.stringify({alg:'RS256',kid:key.kid,...header})));
  const b=authBase64url(new TextEncoder().encode(JSON.stringify({...baseline,...claims})));
  return a+'.'+b+'.'+authBase64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(a+'.'+b)));
}

test('a verified owner identity is returned only after signature and claims pass',async()=>{
  assert.deepEqual(await verifyOwnerToken(await token(),config),{subject:baseline.sub,email:baseline.email,expiresAt:1200000});
});
test('a changed payload with a valid-looking email is rejected',async()=>{
  const parts=(await token()).split('.');parts[1]=authBase64url(new TextEncoder().encode(JSON.stringify({...baseline,sub:'tampered'})));
  await assert.rejects(verifyOwnerToken(parts.join('.'),config),/invalid_signature/);
});
test('wrong issuer and wrong audience are rejected',async()=>{
  await assert.rejects(verifyOwnerToken(await token({iss:'https://attacker.test'}),config),/invalid_issuer/);
  await assert.rejects(verifyOwnerToken(await token({aud:'different-app'}),config),/invalid_audience/);
});
test('algorithm confusion and unknown keys are rejected',async()=>{
  await assert.rejects(verifyOwnerToken(await token({},{alg:'none'}),config),/unsupported_token/);
  await assert.rejects(verifyOwnerToken(await token({},{kid:'unknown'}),config),/unknown_signing_key/);
});
test('a signed token from another account or an unverified email is rejected',async()=>{
  await assert.rejects(verifyOwnerToken(await token({email:'reader@example.test'}),config),/owner_not_allowed/);
  await assert.rejects(verifyOwnerToken(await token({email_verified:false}),config),/unverified_email/);
});
test('expired, future and invalid token times are rejected',async()=>{
  for(const claims of [{exp:1000},{iat:1100},{exp:'1200'},{nbf:1001}])await assert.rejects(verifyOwnerToken(await token(claims),config),/token_time/);
});
test('a different login challenge cannot reuse a valid identity token',async()=>{
  await assert.rejects(verifyOwnerToken(await token({nonce:'another-login'}),config),/invalid_nonce/);
});
test('multi-audience tokens must identify the correct authorized client',async()=>{
  await assert.rejects(verifyOwnerToken(await token({aud:[config.audience,'another']}),config),/invalid_audience/);
  assert.equal((await verifyOwnerToken(await token({aud:[config.audience,'another'],azp:config.audience}),config)).subject,baseline.sub);
});
test('missing owner configuration fails closed',async()=>{
  await assert.rejects(verifyOwnerToken(await token(),{...config,allowedEmail:''}),/auth_not_configured/);
});
test('sessions use high-entropy random values and a non-readable host-only partitioned cookie',async()=>{
  const a=authRandom(),b=authRandom();assert.match(a,/^[A-Za-z0-9_-]{43}$/);assert.notEqual(a,b);
  assert.notEqual(await authHash(a),a);
  const cookie=authCookie(a);for(const value of ['__Host-','Path=/','HttpOnly','Secure','SameSite=None','Partitioned','Max-Age=3600'])assert.ok(cookie.includes(value));
  assert.ok(!cookie.includes('Domain='));assert.throws(()=>authCookie('bad'),/invalid_session/);
});
test('cross-origin requests and state-changing GETs are rejected',()=>{
  assert.equal(authSameOrigin(new Request('https://comments.example.test/p2/api/action',{method:'POST',headers:{Origin:'https://comments.example.test'}})),true);
  assert.equal(authSameOrigin(new Request('https://comments.example.test/p2/api/action',{method:'POST',headers:{Origin:'https://attacker.test'}})),false);
  assert.equal(authSameOrigin(new Request('https://comments.example.test/p2/api/action')),false);
});
test('expired, revoked, excessive-duration or non-owner sessions are rejected',()=>{
  const session={subject:'owner',email:'owner@example.test',createdAt:1000,expiresAt:2000};
  assert.equal(authSessionValid(session,1500,session.email),true);
  for(const changed of [{revoked:true},{expiresAt:1500},{expiresAt:3601001},{email:'other@example.test'}])assert.equal(authSessionValid({...session,...changed},1500,session.email),false);
});
