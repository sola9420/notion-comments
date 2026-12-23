import {boardAction} from './boards.mjs';
import {site} from './site.mjs';
import {managementTables,managementSetup,managementAction,managementSync,managementStatus,ManagementError,reconcileErased} from './management.mjs';
import {archiveTick,archiveStatus,restoreDrill,testOwnerMail} from './recovery.mjs';
import {readerBook,readerUuid,readerIdentity,readerDraft,readerPublic,readerPublication,readerTestParent,readerTestTitles,readerTestSecret,registeredBook} from './reader-core.mjs';
import {readerHtml,readerAdminHtml} from './reader-ui.mjs';
import {homeId} from './home-board.mjs';
import {ownerAuthTables,ownerIdentity} from './owner-auth.mjs';
import {authHash,authRandom} from './auth-core.mjs';
import {catalogSetup,catalogTick,catalogStatus,catalogLayout} from './catalog.mjs';

const readerJson=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...(status===429?{'Retry-After':'30'}:{})}});
class ReaderError extends Error {constructor(code,status=400){super(code);this.status=status;}}
const readerError=(code,status)=>{throw new ReaderError(code,status);};
const readerRich=text=>[{type:'text',text:{content:text}}];

export async function readerTables(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS reader_books (book_id TEXT PRIMARY KEY,title TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE TABLE IF NOT EXISTS reader_settings (id TEXT PRIMARY KEY,paused INTEGER NOT NULL DEFAULT 0,salt TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS reader_comments (seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,book_id TEXT NOT NULL,parent_id TEXT,reply_to_id TEXT,nickname TEXT NOT NULL,content TEXT NOT NULL,author_hash TEXT NOT NULL,ip_hash TEXT NOT NULL,display_id TEXT NOT NULL,created_at INTEGER NOT NULL,spoiler INTEGER NOT NULL DEFAULT 0,deleted INTEGER NOT NULL DEFAULT 0,purged INTEGER NOT NULL DEFAULT 0,owner INTEGER NOT NULL DEFAULT 0,edited_at INTEGER,unread INTEGER NOT NULL DEFAULT 1,digest TEXT NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS reader_comment_book ON reader_comments(book_id,parent_id,seq)'),
    db.prepare('CREATE INDEX IF NOT EXISTS reader_comment_author ON reader_comments(author_hash,created_at)'),
    db.prepare('CREATE INDEX IF NOT EXISTS reader_comment_ip ON reader_comments(ip_hash,created_at)'),
    db.prepare('CREATE TABLE IF NOT EXISTS reader_reports (seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,comment_id TEXT NOT NULL,book_id TEXT NOT NULL,author_hash TEXT NOT NULL,ip_hash TEXT NOT NULL,reason TEXT NOT NULL,detail TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(comment_id,author_hash))'),
    db.prepare('CREATE TABLE IF NOT EXISTS reader_blocks (author_hash TEXT PRIMARY KEY,until_at INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS reader_ops (seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,field TEXT NOT NULL,target TEXT NOT NULL,value INTEGER NOT NULL,digest TEXT NOT NULL,actor TEXT NOT NULL,source TEXT NOT NULL,created_at INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS reader_lock (id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS reader_test_faults (book_id TEXT PRIMARY KEY)'),
    db.prepare("INSERT OR IGNORE INTO reader_settings(id,paused,salt) VALUES('global',0,?)").bind(authRandom()),
  ]);
}

async function readerLock(db,fn) {
  const owner=authRandom(),now=Date.now();
  const lock=await db.prepare("INSERT INTO reader_lock(id,owner,expires) VALUES('write',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE reader_lock.expires<? RETURNING owner").bind(owner,now+45000,now).first();
  if(lock?.owner!==owner)readerError('busy_retry_same_request',423);
  try{return await fn();}finally{await db.prepare("DELETE FROM reader_lock WHERE id='write' AND owner=?").bind(owner).run();}
}

async function readerNotion(env,path,method='GET',body) {
  const response=await fetch('https://api.notion.com/v1/'+path,{method,headers:{Authorization:'Bearer '+env.NOTION_TOKEN,'Notion-Version':'2026-12-01','Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
  if(!response.ok)readerError('notion_unavailable',503);
  return response.json();
}

async function readerSetup(env,origin) {
  const children=await readerNotion(env,'blocks/'+readerTestParent+'/children?page_size=100');
  const books=[];
  for(const title of readerTestTitles) {
    const saved=await env.P2_DB.prepare('SELECT * FROM reader_books WHERE title=?').bind(title).first();
    let id=saved?.book_id || children.results.find(block=>block.type==='child_page' && block.child_page.title===title)?.id;
    if(!id){const page=await readerNotion(env,'pages','POST',{parent:{type:'page_id',page_id:readerTestParent},properties:{title:{title:readerRich(title)}}});id=page.id;}
    id=readerBook(id);if(!id)readerError('invalid_test_page',503);
    await env.P2_DB.prepare('INSERT OR IGNORE INTO reader_books(book_id,title,enabled) VALUES(?,?,1)').bind(id,title).run();
    const embed=origin+'/reader?book='+id;
    const blocks=await readerNotion(env,'blocks/'+id+'/children?page_size=100');
    if(!blocks.results.some(block=>block.type==='embed' && block.embed.url===embed))await readerNotion(env,'blocks/'+id+'/children','PATCH',{children:[
      {object:'block',type:'paragraph',paragraph:{rich_text:readerRich('隔離測試資料。此頁使用官方防機器人測試金鑰，正式文章尚未開放留言。')}},
      {object:'block',type:'embed',embed:{url:embed}},
    ]});
    books.push({id,title,embed,notion:'https://www.notion.so/'+id.replaceAll('-','')});
  }
  return {books};
}

function publication(env,id){
  if(env.lite)return {allowed:true,enabled:true};
  const token=env.release&&id===homeId?env.HOME_NOTION_TOKEN:env.NOTION_TOKEN;
  return readerPublication(id,token,fetch,env.release);
}
async function readerContext(request,env,id) {
  if(!await registeredBook(env,id))readerError('unknown_book',404);
  const book=await env.P2_DB.prepare('SELECT * FROM reader_books WHERE book_id=?').bind(id).first();
  if(!book||env.lite&&!book.visible)readerError('unknown_book',404);
  const status=await publication(env,id);
  if(!status.allowed&&status.transient&&request.method==='GET')readerError('publication_interrupted',503);
  if(!status.allowed)readerError(status.state==='unpublished'?'page_unpublished':'publication_unknown',503);
  if(env.release&&!status.enabled)book.enabled=0;
  const global=await env.P2_DB.prepare("SELECT * FROM reader_settings WHERE id='global'").first();
  const identity=request.headers.get('X-Reader-Identity');
  const authorHash=readerIdentity(identity)?await authHash('reader:'+identity):null;
  const block=authorHash?await env.P2_DB.prepare('SELECT until_at FROM reader_blocks WHERE author_hash=?').bind(authorHash).first():null;
  return {book,global,authorHash,blockedUntil:block?.until_at>Date.now()?block.until_at:null,testOnly:!env.release};
}
async function readerIp(request,context) {
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(context.global.salt),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const bytes=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode('ip:'+Math.floor(Date.now()/86400000)+':'+(request.headers.get('CF-Connecting-IP')||'unknown')));
  return [...new Uint8Array(bytes)].map(value=>value.toString(16).padStart(2,'0')).join('');
}
async function readerVerify(token,postId,env,action) {
  const prod=env.release;
  const dummy=token==='XXXX.DUMMY.TOKEN.XXXX';
  if(typeof token!=='string'||!token.trim()||token.length>2048||(prod?dummy:!dummy))readerError('verification_required',403);
  const secret=prod?env.TURNSTILE_SECRET:readerTestSecret;
  if(!secret||prod&&secret===readerTestSecret)readerError('verification_unavailable',503);
  const response=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',redirect:'manual',body:new URLSearchParams({secret,response:token,idempotency_key:postId}),signal:AbortSignal.timeout(8000)});
  if(!response.ok)readerError('verification_failed',403);
  const data=await response.json();
  if(data.success!==true || data.hostname!==(prod?prod.host:'example.com') || (prod&&data.action!==action))readerError('verification_failed',403);
}
async function recheckAfterChallenge(env,id,posting){
  if(!env.release)return;
  const status=await publication(env,id);
  if(!status.allowed)readerError(status.state==='unpublished'?'page_unpublished':'publication_unknown',503);
  if(posting&&!status.enabled)readerError('book_closed',403);
}

async function readerTargets(db,rows,bookId) {
  const ids=[...new Set(rows.map(row=>row.reply_to_id).filter(Boolean))];
  if(!ids.length)return new Map();
  const result=await db.prepare('SELECT id,nickname,deleted,purged FROM reader_comments WHERE book_id=? AND id IN('+ids.map(()=>'?').join(',')+')').bind(bookId,...ids).all();
  return new Map(result.results.map(row=>[row.id,row]));
}
// Both boards keep a removed parent only while it has visible replies.
// Apply the same visibility rule before counting and paginating.
const visibleReply='r.deleted=0 AND r.purged=0';
function publicReplies(db,book,root,cursor,limit){
  return db.prepare(`SELECT r.* FROM reader_comments r WHERE r.book_id=? AND r.parent_id=? AND r.seq>? AND ${visibleReply} ORDER BY r.seq LIMIT ?`)
    .bind(book,root,cursor,limit);
}
async function readerList(db,context,cursor) {
  const book=context.book.book_id;
  const rows=await db.prepare(`SELECT * FROM (
    SELECT c.*,(SELECT count(*) FROM reader_comments r WHERE r.book_id=c.book_id AND r.parent_id=c.id AND ${visibleReply}) reply_count
    FROM reader_comments c WHERE c.book_id=? AND c.parent_id IS NULL AND c.seq<?
  ) WHERE (deleted=0 AND purged=0) OR reply_count>0 ORDER BY seq DESC LIMIT 11`)
    .bind(book,cursor||Number.MAX_SAFE_INTEGER).all();
  const roots=rows.results.slice(0,10);
  const batches=roots.length?await db.batch(roots.map(row=>publicReplies(db,book,row.id,0,3))):[];
  const targets=await readerTargets(db,batches.flatMap(b=>b.results),book);
  const items=roots.map((row,i)=>{
    const replies=batches[i].results;
    return {...readerPublic(row),replies:replies.map(r=>readerPublic(r,targets.get(r.reply_to_id))),replyCursor:replies.at(-1)?.seq||0};
  }).filter(row=>!row.deleted||row.replies.length>0);
  return {items,nextCursor:rows.results.length>10?roots.at(-1).seq:null,
    canPost:Boolean(context.book.enabled && !context.global.paused && !context.blockedUntil),closedReason:context.blockedUntil?'blocked':context.global.paused?'site_paused':!context.book.enabled?'book_closed':null,
    blockedUntil:context.blockedUntil,testOnly:context.testOnly};
}

async function readerPost(request,env,context,body,actor) {
  if(actor)body={...body,nickname:''};
  let draft;try{draft=readerDraft(body);}catch(error){readerError(error.message,400);}
  if(!context.authorHash)readerError('invalid_browser_identity',400);
  const digest=await authHash(JSON.stringify({book:context.book.book_id,...draft}));
  const previous=await env.P2_DB.prepare('SELECT id,author_hash,digest FROM reader_comments WHERE id=?').bind(draft.postId).first();
  if(previous){if(previous.author_hash!==context.authorHash || previous.digest!==digest)readerError('request_id_conflict',409);return {accepted:true,id:previous.id,duplicate:true};}
  if(!context.book.enabled)readerError('book_closed',403);
  if(context.global.paused)readerError('site_paused',403);
  if(context.blockedUntil)readerError('blocked',403);
  if(!actor){
    await readerVerify(body.token,draft.postId,env,'comment');
    await recheckAfterChallenge(env,context.book.book_id,true);
  }
  const ipHash=actor?'owner':await readerIp(request,context);
  return readerLock(env.P2_DB,async()=>{
    const retry=await env.P2_DB.prepare('SELECT id,author_hash,digest FROM reader_comments WHERE id=?').bind(draft.postId).first();
    if(retry){if(retry.author_hash!==context.authorHash || retry.digest!==digest)readerError('request_id_conflict',409);return {accepted:true,id:retry.id,duplicate:true};}
    // Recheck switches and blocks in the same serialized write path as moderation.
    const activeBook=await env.P2_DB.prepare('SELECT * FROM reader_books WHERE book_id=?').bind(context.book.book_id).first();
    const activeGlobal=await env.P2_DB.prepare("SELECT paused FROM reader_settings WHERE id='global'").first();
    const activeBlock=await env.P2_DB.prepare('SELECT until_at FROM reader_blocks WHERE author_hash=?').bind(context.authorHash).first();
    if(!activeBook?.enabled || env.lite&&!activeBook.visible || activeGlobal.paused || activeBlock?.until_at>Date.now())readerError('posting_paused',403);
    const now=Date.now();
    if(!actor){
      const recent=await env.P2_DB.prepare('SELECT max(created_at) last_at FROM reader_comments WHERE author_hash=?').bind(context.authorHash).first();
      if(recent?.last_at && now-recent.last_at<30000)readerError('wait_30_seconds',429);
      const burst=await env.P2_DB.prepare('SELECT count(*) n FROM reader_comments WHERE ip_hash=? AND created_at>?').bind(ipHash,now-600000).first();
      const daily=await env.P2_DB.prepare('SELECT count(*) n FROM reader_comments WHERE ip_hash=?').bind(ipHash).first();
      if(burst.n>=20 || daily.n>=100)readerError('ip_rate_limit',429);
    }
    let target=null,parent=null;
    if(draft.replyToId){
      target=await env.P2_DB.prepare('SELECT * FROM reader_comments WHERE id=? AND book_id=?').bind(draft.replyToId,context.book.book_id).first();
      if(!target)readerError('invalid_reply_target',400);
      parent=target.parent_id||target.id;
      const root=await env.P2_DB.prepare('SELECT id FROM reader_comments WHERE id=? AND book_id=? AND parent_id IS NULL').bind(parent,context.book.book_id).first();
      if(!root)readerError('invalid_reply_target',400);
    }
    if(actor){
      // Recheck after the Notion lookup and write lock. Never downgrade an expired post to anonymous.
      if(!(await ownerIdentity(request,env.P2_DB)))readerError('owner_expired',401);
      if(await env.P2_DB.prepare('SELECT 1 FROM reader_ops WHERE id=?').bind(draft.postId).first())readerError('request_id_conflict',409);
      // Do not duplicate the message in the audit log. A root targets its own comment ID.
      await env.P2_DB.batch([
        env.P2_DB.prepare("INSERT INTO reader_ops(id,field,target,value,digest,actor,source,created_at) VALUES(?,?,?,1,'',?,'board',?)")
          .bind(draft.postId,target?'reply':'post',target?.id||draft.postId,actor.email,now),
        env.P2_DB.prepare("INSERT INTO reader_comments(id,book_id,parent_id,reply_to_id,nickname,content,author_hash,ip_hash,display_id,created_at,spoiler,owner,unread,digest) VALUES(?,?,?,?,?,?,?,'owner','',?,?,1,0,?)")
          .bind(draft.postId,context.book.book_id,parent,target?.id||null,site.ownerName,draft.content,context.authorHash,now,Number(draft.spoiler),digest)
      ]);
      return {accepted:true,id:draft.postId,duplicate:false};
    }
    const displayId=(await authHash(context.book.book_id+':'+context.authorHash)).slice(0,8).toUpperCase();
    await env.P2_DB.prepare('INSERT INTO reader_comments(id,book_id,parent_id,reply_to_id,nickname,content,author_hash,ip_hash,display_id,created_at,spoiler,digest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(draft.postId,context.book.book_id,parent,target?.id||null,draft.nickname,draft.content,context.authorHash,ipHash,displayId,now,Number(draft.spoiler),digest).run();
    return {accepted:true,id:draft.postId,duplicate:false};
  });
}

async function readerReport(request,env,context,body) {
  if(!readerUuid(body.id) || !readerUuid(body.commentId) || !['spam','abuse','spoiler','other'].includes(body.reason) || typeof body.detail!=='string' || [...body.detail].length>500 || !context.authorHash)readerError('invalid_report',400);
  const comment=await env.P2_DB.prepare('SELECT id FROM reader_comments WHERE id=? AND book_id=?').bind(body.commentId,context.book.book_id).first();
  if(!comment)readerError('unknown_comment',404);
  const existing=await env.P2_DB.prepare('SELECT id FROM reader_reports WHERE comment_id=? AND author_hash=?').bind(body.commentId,context.authorHash).first();
  if(existing)return {reported:true,duplicate:true};
  await readerVerify(body.token,body.id,env,'report');
  await recheckAfterChallenge(env,context.book.book_id,false);
  const ipHash=await readerIp(request,context);
  return readerLock(env.P2_DB,async()=>{
    if(!await env.P2_DB.prepare('SELECT id FROM reader_comments WHERE id=? AND purged=0').bind(body.commentId).first())readerError('unknown_comment',404);
    const now=Date.now();
    const browser=await env.P2_DB.prepare('SELECT count(*) n FROM reader_reports WHERE author_hash=? AND created_at>?').bind(context.authorHash,now-600000).first();
    const ip=await env.P2_DB.prepare('SELECT count(*) n FROM reader_reports WHERE ip_hash=? AND created_at>?').bind(ipHash,now-600000).first();
    if(browser.n>=5 || ip.n>=20)readerError('report_rate_limit',429);
    await env.P2_DB.prepare('INSERT OR IGNORE INTO reader_reports(id,comment_id,book_id,author_hash,ip_hash,reason,detail,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .bind(body.id,body.commentId,context.book.book_id,context.authorHash,ipHash,body.reason,body.detail.trim(),now).run();
    return {reported:true};
  });
}

async function readerAdmin(request,env,body,url) {
  if(!env.release)await ownerAuthTables(env.P2_DB);
  const actor=await ownerIdentity(request,env.P2_DB);
  if(!actor)readerError('unauthorized',401);
  if(!env.release)await managementTables(env.P2_DB);
  const action=url.pathname.slice('/reader/admin/'.length);
  if(env.lite&&action==='boards')return boardAction(env,body,actor);
  if(env.lite&&action==='catalog')readerError('not_found',404);
  const homeSwitch=env.lite||body.target===homeId&&!!env.HOME_NOTION_TOKEN;
  if(env.release&&(!['list','archive','action','catalog'].includes(action)||action==='catalog'&&body.mode!=='scan'||action==='archive'&&body.mode==='test-mail'||action==='action'&&body.field==='enabled'&&!homeSwitch))readerError('not_found',404);
  if(action==='catalog'){
    if(['prepareLayout','testLayout'].includes(body.mode))return catalogLayout(env,url.origin,body.mode);
    if(body.mode==='setup')return catalogSetup(env,url.origin);
    if(body.mode==='scan')return catalogTick(env);
    readerError('invalid_mode',400);
  }
  if(action==='archive'){
    if(body.mode==='status')return archiveStatus(env);
    if(body.mode==='test-mail')return testOwnerMail(env);
    if(!env.READER_BACKUP)readerError('missing_backup',503);
    if(body.mode==='drill'){
      if(!Number.isSafeInteger(body.day))readerError('invalid_day',400);
      return restoreDrill(env.READER_BACKUP,body.day);
    }
    readerError('invalid_mode',400);
  }
  if(action==='connect')return managementSetup(env,url.origin);
  if(action==='action')return managementAction(env,body,actor);
  if(action==='setup')return readerSetup(env,url.origin);
  if(action==='fault_once'){
    const id=readerBook(body.book);
    if(!id || !await env.P2_DB.prepare('SELECT book_id FROM reader_books WHERE book_id=?').bind(id).first())readerError('unknown_book',404);
    await env.P2_DB.prepare('INSERT OR IGNORE INTO reader_test_faults(book_id) VALUES(?)').bind(id).run();
    return {armed:true};
  }
  if(action==='list'){
    const books=await env.P2_DB.prepare('SELECT * FROM reader_books ORDER BY title').all();
    const settings=await env.P2_DB.prepare("SELECT paused FROM reader_settings WHERE id='global'").first();
    const {focus=null,before=null,trash=false}=body;
    if(typeof trash!=='boolean')readerError('invalid_request',400);
    if((focus!==null&&!readerUuid(focus))||(before!==null&&(!Number.isSafeInteger(before)||before<=0)))readerError('invalid_cursor',400);
    const scope='c.purged=0 AND (? IS NULL OR c.id=? OR c.reply_to_id=?)';
    const trashCount=await env.P2_DB.prepare(`SELECT count(*) AS n FROM reader_comments c WHERE c.deleted=1 AND ${scope}`)
      .bind(focus,focus,focus).first();
    const comments=await env.P2_DB.prepare(`SELECT c.*,(SELECT id FROM reader_ops o WHERE o.target=c.id AND o.field='deleted' ORDER BY seq DESC LIMIT 1) deletion,(SELECT count(*) FROM reader_reports r WHERE r.comment_id=c.id) report_count,
      (SELECT max(value) FROM reader_ops o WHERE o.target=c.id AND o.field='reviewed') reviewed,
      (SELECT max(seq) FROM reader_reports r WHERE r.comment_id=c.id) latest_report
      FROM reader_comments c WHERE c.deleted=? AND ${scope} AND (? IS NULL OR c.seq<?)
      AND (? IS NULL OR ? IS NULL OR c.id<>?)
      ORDER BY (c.id=?) DESC,c.seq DESC LIMIT 101`).bind(Number(trash),focus,focus,focus,before,before,before,focus,focus,focus).all();
    const rows=comments.results.slice(0,100);
    const reports=await env.P2_DB.prepare(`SELECT r.seq,r.comment_id,r.reason,r.detail,r.created_at FROM reader_reports r
      WHERE r.comment_id IN (SELECT value FROM json_each(?)) ORDER BY seq DESC`).bind(JSON.stringify(rows.map(c=>c.id))).all();
    return {lite:!!env.lite,management:await managementStatus(env),catalog:await catalogStatus(env.P2_DB),books:books.results,paused:Boolean(settings.paused),trashCount:trashCount.n,comments:rows.map(({author_hash,ip_hash,digest,...row})=>row),next:comments.results.length>100?rows.at(-1).seq:null,reports:reports.results,owner:actor.email};
  }
  readerError('invalid_admin_action',400);
}

// The queue carries a timestamp only. Always read current data, never replay a moderation command.
export async function readerSchedule(env,run=managementSync,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
  const start=Date.now();
  let sent=false;
  if(env.READER_POLL){
    try{await env.READER_POLL.send({kind:'poll',start},{delaySeconds:30});sent=true;}
    catch{console.error('reader queue unavailable');}
  }
  let sync;
  try{sync=await run(env,'cron');}catch{sync={errors:[{error:'sync_failed'}]};}
  if(sync?.catalog){
    try{
      const report=await catalogTick(env);
      if(report.errors.length)sync.errors.push({error:'catalog_failed'});
    }catch(e){if(e.message!=='catalog_busy')sync.errors.push({error:'catalog_failed'});}
  }
  try{
    await archiveTick(env,sync);
    if(env.READER_BACKUP)await reconcileErased(env);
  }catch{console.error('reader maintenance failed');}
  // Until a consumer has actually completed a round, keep the inline fallback.
  if(sent&&sync?.lastQueue&&start-sync.lastQueue<75000)return;
  const wait=30000-(Date.now()-start);
  if(wait>0)await pause(wait);
  await run(env,'cron');
}
export default {
  async queue(batch,env){
    const now=Date.now();
    if(!batch.messages.some(m=>m.body?.kind==='poll'&&Number.isSafeInteger(m.body.start)&&now>=m.body.start&&now-m.body.start<55000))return;
    const run=await managementSync(env,'queue');
    if(!run)batch.retryAll({delaySeconds:3});
  },
  async scheduled(controller,env,ctx) {
    if(!env.P2_DB)return;
    ctx.waitUntil(readerSchedule(env));
  },
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    if(request.method==='GET'&&url.pathname==='/reader/layout-preview')return new Response('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>留言框高度範本</title><style>body{color-scheme:light dark;background:Canvas;color:CanvasText;text-align:center;font:16px system-ui}h1{font-size:20px}output{font-size:26px}</style><h1>留言框高度範本</h1><output></output><p>此範本不會讀取或接收留言。</p><script>function measure(){document.querySelector("output").textContent=innerWidth+" × "+innerHeight+" px"}measure();addEventListener("resize",measure)</script></html>',{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
    if(request.method==='GET' && url.pathname==='/reader')return new Response(readerHtml,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
    if(request.method==='GET' && url.pathname==='/reader/admin')return new Response(readerAdminHtml,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
    if(!url.pathname.startsWith('/reader/api/') && !url.pathname.startsWith('/reader/admin/'))return readerJson({error:'not_found'},404);
    if(!env.P2_DB)return readerJson({error:'database_unavailable'},503);
    const isWrite=request.method==='POST';
    if((!isWrite && request.method!=='GET') || (isWrite && request.headers.get('Origin')!==url.origin))return readerJson({error:'invalid_origin_or_method'},403);
    try {
      let body={};if(isWrite){const raw=await request.text();if(new TextEncoder().encode(raw).length>64000)readerError('too_large',413);try{body=JSON.parse(raw);}catch{readerError('invalid_json',400);}if(!body || typeof body!=='object' || Array.isArray(body))readerError('invalid_json',400);}
      if(!env.release)await readerTables(env.P2_DB);
      if(url.pathname.startsWith('/reader/admin/')){if(!isWrite)readerError('invalid_method',405);const result=await readerAdmin(request,env,body,url);
        if(!env.lite && ctx && /\/(action|connect)$/.test(url.pathname) && !result.duplicate)ctx.waitUntil(managementSync(env,'background',result.id));
        return readerJson(result);}
      const bookId=readerBook(isWrite?body.book:url.searchParams.get('book'));if(!bookId)readerError('invalid_book',400);
      const action=url.pathname.slice('/reader/api/'.length);
      const ownerWrite=isWrite&&(action==='post'||action==='result')&&body.asOwner===true;
      const actor=ownerWrite||(!isWrite&&action==='list')?await ownerIdentity(request,env.P2_DB):null;
      if(ownerWrite&&!actor)readerError('owner_expired',401);
      const context=await readerContext(request,env,bookId);
      if(actor){context.authorHash='owner:'+actor.email;context.blockedUntil=null;}
      if(action==='list' && !isWrite){const cursor=url.searchParams.get('cursor');if(cursor && !/^[1-9][0-9]{0,15}$/.test(cursor))readerError('invalid_cursor',400);return readerJson({...await readerList(env.P2_DB,context,Number(cursor)||null),ownerMode:!!actor});}
      if(action==='replies' && !isWrite){
        const root=url.searchParams.get('root'),cursor=Number(url.searchParams.get('cursor')||0);if(!readerUuid(root) || !Number.isSafeInteger(cursor)||cursor<0)readerError('invalid_cursor',400);
        const rows=await publicReplies(env.P2_DB,bookId,root,cursor,4).all();
        const targets=await readerTargets(env.P2_DB,rows.results,bookId);
        return readerJson({items:rows.results.slice(0,3).map(row=>readerPublic(row,targets.get(row.reply_to_id))),hasMore:rows.results.length>3});
      }
      if(action==='result' && isWrite){if(!context.authorHash || !readerUuid(body.postId))readerError('invalid_request',400);const row=await env.P2_DB.prepare('SELECT id FROM reader_comments WHERE id=? AND book_id=? AND author_hash=?').bind(body.postId,bookId,context.authorHash).first();return readerJson({accepted:Boolean(row),id:row?.id||null});}
      if(action==='post' && isWrite){
        const result=await readerPost(request,env,context,body,actor);
        if(!env.release&&!result.duplicate){const fault=await env.P2_DB.prepare('DELETE FROM reader_test_faults WHERE book_id=? RETURNING book_id').bind(bookId).first();if(fault)readerError('temporarily_unavailable',503);}
        if(!env.lite && ctx && !result.duplicate)ctx.waitUntil(managementSync(env,'background',body.postId));
        return readerJson(result,201);
      }
      if(action==='report' && isWrite)return readerJson(await readerReport(request,env,context,body));
      return readerJson({error:'not_found'},404);
    }catch(error){if(error instanceof ManagementError)return readerJson({error:error.message},error.status);return readerJson({error:error instanceof ReaderError?error.message:'temporarily_unavailable'},error instanceof ReaderError?error.status:503);}
  },
};
