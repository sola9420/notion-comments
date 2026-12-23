import {site} from './site.mjs';
import {readerTestParent,readerUuid} from './reader-core.mjs';
import {ownerAuthConfig} from './owner-auth.mjs';

const productionOrigin=site.origin;
const excluded=new Set([readerTestParent,'f0000000-0000-4000-8000-000000000015','f0000000-0000-4000-8000-000000000016','f0000000-0000-4000-8000-000000000017']);
const idKeys=['BOOK_DATABASE','BOOK_SOURCE','ADMIN_DATABASE','ADMIN_SOURCE','ADMIN_PARENT','LAYOUT_PAGE','LAYOUT_PARENT','PILOT_BOOK'];
const validKey=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{18,128}$/.test(s)&&!/^\dx0{8}/i.test(s);
export function inspectConfig(env){
  const missing=[];
  const check=(valid,key)=>{if(!valid)missing.push(key);};
  const lite=env.RELEASE_MODE==='lite';
  check(lite||env.RELEASE_MODE==='pro','RELEASE_MODE');
  check(env.PUBLIC_ORIGIN===productionOrigin,'PUBLIC_ORIGIN');
  check(validKey(env.TURNSTILE_SITEKEY),'TURNSTILE_SITEKEY');
  check(validKey(env.TURNSTILE_SECRET)&&env.TURNSTILE_SECRET!==env.TURNSTILE_SITEKEY,'TURNSTILE_SECRET');
  if(!lite)check(typeof env.NOTION_TOKEN==='string'&&env.NOTION_TOKEN.trim().length>=20,'NOTION_TOKEN');
  check(typeof env.ACCESS_AUD==='string'&&/^[0-9a-f]{64}$/.test(env.ACCESS_AUD)&&env.ACCESS_AUD!==ownerAuthConfig.audience,'ACCESS_AUD');
  if(!lite){
  for(const key of idKeys)check(readerUuid(env[key])&&env[key].toLowerCase()===env[key]&&!excluded.has(env[key]),key);
  const ids=idKeys.filter(k=>k!=='LAYOUT_PARENT').map(k=>env[k]);
  check(new Set(ids).size===ids.length&&(!ids.includes(env.LAYOUT_PARENT)||env.LAYOUT_PARENT===env.ADMIN_PARENT),'scope_separation');
  check(!ids.includes(site.homeId),'home_separation');
  }
  check(typeof env.COMMENTS_DB?.batch==='function'&&typeof env.COMMENTS_DB?.prepare==='function','COMMENTS_DB');
  check(typeof env.READER_BACKUP?.batch==='function'&&typeof env.READER_BACKUP?.prepare==='function'&&env.COMMENTS_DB!==env.READER_BACKUP,'READER_BACKUP');
  if(!lite)check(typeof env.READER_POLL?.send==='function','READER_POLL');
  if(!lite&&site.sender){
  check(typeof env.READER_MAIL?.send==='function','READER_MAIL');
  check(typeof env.READER_TO==='string'&&env.READER_TO.toLowerCase()===ownerAuthConfig.allowedEmail,'READER_TO');
  check(env.READER_FROM===site.sender,'READER_FROM');
  }
  return missing;
}
export function releaseConfig(env){
  if(inspectConfig(env).length)throw Error('configuration_incomplete');
  if(env.RELEASE_MODE==='lite')return {mode:'lite',origin:site.origin,host:new URL(site.origin).hostname,home:site.homeId,audience:env.ACCESS_AUD};
  return {origin:productionOrigin,host:new URL(productionOrigin).hostname,publicOrigin:site.publicOrigin,home:site.homeId,
    source:env.BOOK_SOURCE,database:env.BOOK_DATABASE,managementDatabase:env.ADMIN_DATABASE,managementSource:env.ADMIN_SOURCE,
    managementParent:env.ADMIN_PARENT,template:env.LAYOUT_PAGE,templateParent:env.LAYOUT_PARENT,pilot:env.PILOT_BOOK,audience:env.ACCESS_AUD};
}
export function bindings(env){
  const release=releaseConfig(env);
  // Only an explicit UTC activation time enables discovery. Keep the original
  // release marker stable in both D1 stores, including the existing pilot book.
  const from=env.NEW_BOOKS_FROM;
  const newBooksFrom=typeof from==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(from)
    &&Number.isFinite(Date.parse(from))&&new Date(from).toISOString()===from?from:null;
  return {...env,lite:env.RELEASE_MODE==='lite',release,newBooksFrom,P2_DB:env.COMMENTS_DB};
}
// Both databases must be explicitly prepared. Never initialize a test database on first traffic.
export async function confirmStorage(env,includeBackup=true){
  const marker=async(db,kind)=>{
    const row=await db.prepare('SELECT role,scope FROM release_scope WHERE origin=?').bind(env.release.origin).first();
    if(row?.role!==kind||row.scope!==JSON.stringify(env.release))throw Error('storage_mismatch');
  };
  await marker(env.P2_DB,'comments');
  if(includeBackup)await marker(env.READER_BACKUP,'backup');
}
