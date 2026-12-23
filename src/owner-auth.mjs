import {site} from './site.mjs';
import {authRandom,authHash,verifyOwnerToken,authCookie,authSameOrigin,authSessionValid} from './auth-core.mjs';

export const ownerAuthConfig={
  issuer:site.issuer,
  audience:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  allowedEmail:site.ownerEmail,
};
const ownerCookieName='__Host-guestbook_owner';
const ownerTokenPattern=/^[A-Za-z0-9_-]{43}$/;
const ownerJson=(value,status=200,headers={})=>Response.json(value,{status,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer',...headers}});
let ownerKeyCache;

export async function ownerAuthTables(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS owner_tickets (id TEXT PRIMARY KEY,challenge TEXT NOT NULL,expires INTEGER NOT NULL,state TEXT NOT NULL,grant_hash TEXT,email TEXT,subject TEXT,identity_expires INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS owner_sessions (id TEXT PRIMARY KEY,email TEXT NOT NULL,subject TEXT NOT NULL,created_at INTEGER NOT NULL,expires INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS p2_actor (op_id TEXT PRIMARY KEY,email TEXT NOT NULL,subject TEXT NOT NULL)'),
  ]);
}

async function ownerKeys() {
  if(ownerKeyCache?.expires>Date.now())return ownerKeyCache.keys;
  const response=await fetch(ownerAuthConfig.issuer+'/cdn-cgi/access/certs',{signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw new Error('identity_provider_unavailable');
  const data=await response.json();
  if(!Array.isArray(data.keys))throw new Error('invalid_identity_provider_keys');
  ownerKeyCache={keys:data.keys,expires:Date.now()+300000};
  return data.keys;
}

export async function ownerIdentity(request,db) {
  const raw=(request.headers.get('Cookie')||'').split(';').map(part=>part.trim()).find(part=>part.startsWith(ownerCookieName+'='))?.slice(ownerCookieName.length+1);
  if(!raw || !ownerTokenPattern.test(raw))return null;
  const row=await db.prepare('SELECT * FROM owner_sessions WHERE id=?').bind(await authHash(raw)).first();
  if(!row || !authSessionValid({email:row.email,subject:row.subject,createdAt:row.created_at,expiresAt:row.expires},Date.now(),ownerAuthConfig.allowedEmail))return null;
  return {email:row.email,subject:row.subject,sessionHash:row.id,expiresAt:row.expires};
}

export async function ownerAuthRoute(request,env) {
  const url=new URL(request.url);
  const access=env.release?{...ownerAuthConfig,audience:env.release.audience}:ownerAuthConfig;
  if(url.pathname==='/p2/bridge' && request.method==='GET') {
    return new Response(`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>正在準備站主登入</title><p>正在準備站主登入…</p><script>
window.addEventListener('message',event=>{
 if(event.origin!==location.origin || event.source!==window.opener || event.data?.type!=='guestbook-login-init')return;
 const {ticket,verifier}=event.data;
 if(![ticket,verifier].every(value=>typeof value==='string' && /^[A-Za-z0-9_-]{43}$/.test(value)))return;
 sessionStorage.setItem('guestbook-proof-'+ticket,verifier);
 location.replace('/p2/access?ticket='+ticket);
});
if(window.opener)window.opener.postMessage({type:'guestbook-login-ready'},location.origin);
</script></html>`,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"}});
  }
  const isCallback=url.pathname==='/p2/access';
  if(!isCallback && !url.pathname.startsWith('/p2/api/auth/'))return null;
  if(!env.P2_DB)return ownerJson({error:'auth_unavailable'},503);
  if(!isCallback && !authSameOrigin(request))return ownerJson({error:'invalid_origin_or_method'},403);
  if(isCallback && request.method!=='GET')return ownerJson({error:'invalid_method'},405);
  try {
    await ownerAuthTables(env.P2_DB);
    if(isCallback) {
      const ticket=url.searchParams.get('ticket');
      const assertion=request.headers.get('Cf-Access-Jwt-Assertion');
      if(!assertion)return ownerJson({error:'access_authentication_required'},401);
      if(!ticket || !ownerTokenPattern.test(ticket))return ownerJson({error:'restart_login_from_management_page'},400);
      const id=await authHash(ticket);
      const row=await env.P2_DB.prepare("SELECT * FROM owner_tickets WHERE id=? AND state='pending' AND expires>?").bind(id,Date.now()).first();
      if(!row)return ownerJson({error:'login_expired_or_used'},401);
      let identity;
      try {identity=await verifyOwnerToken(assertion,{...access,keys:await ownerKeys()});}
      catch(error){if(error.message!=='unknown_signing_key')throw error;ownerKeyCache=null;identity=await verifyOwnerToken(assertion,{...access,keys:await ownerKeys()});}
      const grant=authRandom();
      const updated=await env.P2_DB.prepare("UPDATE owner_tickets SET state='verified',grant_hash=?,email=?,subject=?,identity_expires=? WHERE id=? AND state='pending' AND expires>? RETURNING id")
        .bind(await authHash(grant),identity.email,identity.subject,identity.expiresAt,id,Date.now()).first();
      if(!updated)return ownerJson({error:'login_expired_or_used'},401);
      const nonce=authRandom();
      const message=JSON.stringify({ticket,grant});
      return new Response('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>站主身分驗證完成</title><h1>站主身分驗證完成</h1><p id="status">正在確認登入視窗…</p><script nonce="'+nonce+'">(async()=>{const data='+message+';const key="guestbook-proof-"+data.ticket;const verifier=sessionStorage.getItem(key);if(!verifier){document.querySelector("#status").textContent="登入視窗無法確認，請回到管理頁重新登入。";return;}const response=await fetch("/p2/api/auth/approve",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...data,verifier})});if(response.ok){sessionStorage.removeItem(key);document.querySelector("#status").textContent="登入完成，可以關閉此視窗。";window.close();}else document.querySelector("#status").textContent="登入已過期，請重新登入。";})();</script></html>',{headers:{
        'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
        'Content-Security-Policy':"default-src 'none'; connect-src 'self'; script-src 'nonce-"+nonce+"'; frame-ancestors 'none'; base-uri 'none'",
        'X-Content-Type-Options':'nosniff',
      }});
    }
    const raw=await request.text();
    if(raw.length>2048)return ownerJson({error:'too_large'},413);
    let body;try{body=JSON.parse(raw);}catch{return ownerJson({error:'invalid_json'},400);}
    const action=url.pathname.slice('/p2/api/auth/'.length);
    if(action==='start') {
      if(!ownerTokenPattern.test(body.challenge || ''))return ownerJson({error:'invalid_challenge'},400);
      await env.P2_DB.batch([
        env.P2_DB.prepare('DELETE FROM owner_tickets WHERE expires<=?').bind(Date.now()),
        env.P2_DB.prepare('DELETE FROM owner_sessions WHERE expires<=?').bind(Date.now()),
      ]);
      const ticket=authRandom();
      await env.P2_DB.prepare("INSERT INTO owner_tickets(id,challenge,expires,state) VALUES(?,?,?,'pending')").bind(await authHash(ticket),body.challenge,Date.now()+300000).run();
      return ownerJson({ticket,url:url.origin+'/p2/access?ticket='+ticket});
    }
    if(action==='approve') {
      if(![body.ticket,body.verifier,body.grant].every(value=>typeof value==='string' && ownerTokenPattern.test(value)))return ownerJson({error:'invalid_login_proof'},400);
      const approved=await env.P2_DB.prepare("UPDATE owner_tickets SET state='approved',grant_hash=NULL WHERE id=? AND challenge=? AND grant_hash=? AND state='verified' AND expires>? RETURNING id")
        .bind(await authHash(body.ticket),await authHash(body.verifier),await authHash(body.grant),Date.now()).first();
      return ownerJson(approved?{approved:true}:{error:'login_expired_or_used'},approved?200:401);
    }
    if(action==='finish') {
      if(![body.ticket,body.verifier].every(value=>typeof value==='string' && ownerTokenPattern.test(value)))return ownerJson({error:'invalid_login_proof'},400);
      const ticketStatus=await env.P2_DB.prepare('SELECT state,expires FROM owner_tickets WHERE id=? AND challenge=?').bind(await authHash(body.ticket),await authHash(body.verifier)).first();
      if(ticketStatus && ticketStatus.expires>Date.now() && ['pending','verified'].includes(ticketStatus.state))return ownerJson({pending:true},425);
      const id=await authHash(body.ticket),proof=await authHash(body.verifier);
      const now=Date.now();
      const row=await env.P2_DB.prepare("SELECT * FROM owner_tickets WHERE id=? AND challenge=? AND state='approved' AND expires>?").bind(id,proof,now).first();
      if(!row || row.email!==ownerAuthConfig.allowedEmail || row.identity_expires<=now+1000)return ownerJson({error:'login_expired_or_used'},401);
      const session=authRandom(),expires=Math.min(now+1800000,row.identity_expires);
      const results=await env.P2_DB.batch([
        env.P2_DB.prepare("INSERT INTO owner_sessions(id,email,subject,created_at,expires) SELECT ?,email,subject,?,? FROM owner_tickets WHERE id=? AND challenge=? AND state='approved' AND expires>?")
          .bind(await authHash(session),now,expires,id,proof,now),
        env.P2_DB.prepare("UPDATE owner_tickets SET state='used' WHERE id=? AND challenge=? AND state='approved' AND expires>?").bind(id,proof,now),
      ]);
      if(results[0].meta.changes!==1)return ownerJson({error:'login_expired_or_used'},401);
      return ownerJson({loggedIn:true,email:row.email,expiresAt:expires},200,{'Set-Cookie':authCookie(session,Math.floor((expires-now)/1000))});
    }
    if(action==='logout') {
      const identity=await ownerIdentity(request,env.P2_DB);
      if(identity)await env.P2_DB.prepare('DELETE FROM owner_sessions WHERE id=?').bind(identity.sessionHash).run();
      return ownerJson({loggedOut:true},200,{'Set-Cookie':ownerCookieName+'=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0'});
    }
    return ownerJson({error:'not_found'},404);
  }catch{return ownerJson({error:'owner_authentication_failed'},401);}
}
