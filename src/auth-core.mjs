// Provider-independent verification. No unverified header or email grants access.
export function authBase64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}

function authDecode(value) {
  if(!/^[A-Za-z0-9_-]+$/.test(value) || value.length%4===1)throw new Error('invalid_token_encoding');
  return Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')+'='.repeat((4-value.length%4)%4)),char=>char.charCodeAt(0));
}

export async function authHash(value) {
  return authBase64url(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));
}

export function authRandom() {
  return authBase64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function verifyOwnerToken(token,config) {
  if(typeof token!=='string' || token.length>16384)throw new Error('invalid_token');
  if(!config.issuer || !config.audience || !config.allowedEmail || !Array.isArray(config.keys))throw new Error('auth_not_configured');
  const parts=token.split('.');
  if(parts.length!==3)throw new Error('invalid_token');
  let header,claims;
  try{
    header=JSON.parse(new TextDecoder().decode(authDecode(parts[0])));
    claims=JSON.parse(new TextDecoder().decode(authDecode(parts[1])));
  }catch{throw new Error('invalid_token');}
  if(!header || header.alg!=='RS256' || typeof header.kid!=='string' || header.crit!==undefined)throw new Error('unsupported_token');
  const candidates=config.keys.filter(key=>key.kid===header.kid && key.kty==='RSA' && (!key.alg || key.alg==='RS256') && (!key.use || key.use==='sig'));
  if(candidates.length!==1)throw new Error('unknown_signing_key');
  const key=await crypto.subtle.importKey('jwk',candidates[0],{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
  const valid=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,authDecode(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1]));
  if(!valid)throw new Error('invalid_signature');
  const now=config.now ?? Math.floor(Date.now()/1000);
  if(!claims || claims.iss!==config.issuer)throw new Error('invalid_issuer');
  const audience=Array.isArray(claims.aud)?claims.aud:[claims.aud];
  if(!audience.includes(config.audience) || (audience.length>1 && claims.azp!==config.audience) || (claims.azp!==undefined && claims.azp!==config.audience))throw new Error('invalid_audience');
  if(!Number.isFinite(claims.exp) || claims.exp<=now || !Number.isFinite(claims.iat) || claims.iat>now+60 || claims.iat>claims.exp || (claims.nbf!==undefined && (!Number.isFinite(claims.nbf) || claims.nbf>now)))throw new Error('expired_or_invalid_token_time');
  if(typeof claims.sub!=='string' || !claims.sub || claims.sub.length>255)throw new Error('invalid_subject');
  if(config.nonce!==undefined && (typeof config.nonce!=='string' || !config.nonce || claims.nonce!==config.nonce))throw new Error('invalid_nonce');
  if(config.requireVerifiedEmail && claims.email_verified!==true)throw new Error('unverified_email');
  if(typeof claims.email!=='string' || claims.email.toLowerCase()!==config.allowedEmail.toLowerCase())throw new Error('owner_not_allowed');
  return {subject:claims.sub,email:claims.email.toLowerCase(),expiresAt:claims.exp*1000};
}

export function authCookie(token,seconds=3600) {
  if(!/^[A-Za-z0-9_-]{43}$/.test(token) || !Number.isSafeInteger(seconds) || seconds<1 || seconds>3600)throw new Error('invalid_session');
  return '__Host-guestbook_owner='+token+'; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age='+seconds;
}

export function authSameOrigin(request) {
  return request.method==='POST' && request.headers.get('Origin')===new URL(request.url).origin;
}

export function authSessionValid(session,now,ownerEmail) {
  return Boolean(session && typeof ownerEmail==='string' && ownerEmail && typeof session.email==='string' &&
    session.email.toLowerCase()===ownerEmail.toLowerCase() && typeof session.subject==='string' && session.subject &&
    session.revoked!==true && Number.isFinite(session.expiresAt) && session.expiresAt>now &&
    Number.isFinite(session.createdAt) && session.createdAt<=now && session.expiresAt-session.createdAt<=3600000);
}
