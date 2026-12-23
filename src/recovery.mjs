import {authHash} from './auth-core.mjs';

// Explicit allowlist. Never export Cloudflare secrets, owner sessions, login tickets or test faults.
const archiveFields={
  books:'book_id title enabled',
  settings:'id paused salt',
  comments:'seq id book_id parent_id reply_to_id nickname content author_hash ip_hash display_id created_at spoiler deleted purged owner edited_at unread digest',
  ops:'seq id field target value digest actor source created_at',
  reports:'seq id comment_id book_id author_hash ip_hash reason detail created_at',
  blocks:'author_hash until_at',
  mirrors:'comment_id page_id version snapshot pending error mirrored_at warning'
};
const sections=Object.keys(archiveFields);
const backupDay=now=>Math.floor((now+28800000)/86400000);
const backupDate=day=>new Date(day*86400000).toISOString().slice(0,10);
const byteSize=s=>new TextEncoder().encode(s).length;
function requireBackup(condition,reason){if(!condition)throw Error(reason);}
export async function archiveTables(db){
  requireBackup(db,'missing_backup');
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS daily (day INTEGER PRIMARY KEY,at INTEGER NOT NULL,digest TEXT NOT NULL,bytes INTEGER NOT NULL,parts INTEGER NOT NULL,counts TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS chunks (day INTEGER NOT NULL,part INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(day,part))'),
    db.prepare('CREATE TABLE IF NOT EXISTS erased (id TEXT PRIMARY KEY,at INTEGER NOT NULL,spoiler INTEGER NOT NULL,operation TEXT NOT NULL UNIQUE,actor TEXT NOT NULL,source TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS recovery_state (id TEXT PRIMARY KEY,data TEXT NOT NULL)')
  ]);
}
export async function writeArchive(env,now=Date.now()){
  const db=env.READER_BACKUP,day=backupDay(now);
  await archiveTables(db);
  // Batch reads are one D1 transaction, including the moderation ledger.
  const results=await env.P2_DB.batch(sections.map(k=>env.P2_DB.prepare('SELECT '+archiveFields[k].split(' ').join(',')+(k==='books'&&env.lite?',visible':'')+' FROM reader_'+k+' ORDER BY 1')));
  const tables=Object.fromEntries(sections.map((k,i)=>[k,results[i].results]));
  requireBackup(tables.settings.length===1&&tables.books.length>0,'empty_source');
  const counts=Object.fromEntries(sections.map(k=>[k,tables[k].length]));
  const data=JSON.stringify({format:1,day,tables}),bytes=byteSize(data);
  requireBackup(bytes<=12000000,'archive_too_large');
  const digest=await authHash(data),parts=[];
  for(let i=0;i<data.length;){
    let end=Math.min(i+230000,data.length);
    if(end<data.length&&/[\uD800-\uDBFF]/.test(data[end-1]))end--;
    parts.push(data.slice(i,end));i=end;
  }
  // Keep the last successful snapshot intact if the new batch fails.
  await db.batch([
    db.prepare('DELETE FROM chunks WHERE day=? OR day<=?').bind(day,day-30),
    db.prepare('DELETE FROM daily WHERE day<=?').bind(day-30),
    ...parts.map((part,i)=>db.prepare('INSERT INTO chunks VALUES(?,?,?)').bind(day,i,part)),
    db.prepare('INSERT OR REPLACE INTO daily VALUES(?,?,?,?,?,?)').bind(day,now,digest,bytes,parts.length,JSON.stringify(counts))
  ]);
  return {day,bytes,counts};
}
export async function readArchive(db,day){
  const [header,parts,erased]=await db.batch([
    db.prepare('SELECT * FROM daily WHERE day=?').bind(day),
    db.prepare('SELECT * FROM chunks WHERE day=? ORDER BY part').bind(day),
    db.prepare('SELECT * FROM erased ORDER BY at')
  ]);
  const entry=header.results[0];
  requireBackup(entry&&parts.results.length===entry.parts,'missing_archive');
  const data=parts.results.map(x=>x.body).join('');
  requireBackup(await authHash(data)===entry.digest&&byteSize(data)===entry.bytes,'invalid_digest');
  const {format,day:savedDay,tables}=JSON.parse(data);
  requireBackup(format===1&&savedDay===day,'invalid_archive');
  const counts=JSON.parse(entry.counts);
  for(const k of sections)requireBackup(tables[k].length===counts[k],'invalid_count');
  const removed=new Map(erased.results.map(e=>[e.id,e]));
  for(const c of tables.comments){
    const e=removed.get(c.id);
    if(!e&&!c.purged)continue;
    Object.assign(c,{purged:1,deleted:1,unread:0,spoiler:e?.spoiler??c.spoiler,nickname:'',content:'',display_id:'',author_hash:'',ip_hash:'',edited_at:null,digest:''});
    if(!e)removed.set(c.id,{});
  }
  for(const op of tables.ops)if((op.field==='content'&&removed.has(op.target))||(op.field==='reply'&&removed.has(op.id))){
    op.value=0;op.digest='';
  }
  for(const r of tables.reports)if(removed.has(r.comment_id))r.detail='';
  const known=new Set(tables.ops.map(o=>o.id));
  let seq=tables.ops.at(-1)?.seq||0;
  for(const e of erased.results)if(!known.has(e.operation)&&tables.comments.some(c=>c.id===e.id)){
    tables.ops.push({seq:++seq,id:e.operation,field:'purge',target:e.id,value:1,digest:'',actor:e.actor,source:e.source,created_at:e.at});
  }
  for(const m of tables.mirrors)if(removed.has(m.comment_id)){m.version=-1;m.pending=null;m.snapshot=null;}
  const ids=new Map(tables.comments.map(c=>[c.id,c]));
  requireBackup(ids.size===tables.comments.length,'duplicate_comment');
  for(const c of tables.comments){
    const root=ids.get(c.parent_id),target=ids.get(c.reply_to_id);
    requireBackup(tables.books.some(b=>b.book_id===c.book_id),'missing_book');
    if(c.parent_id||c.reply_to_id)requireBackup(root&&target&&!root.parent_id&&root.book_id===c.book_id&&target.book_id===c.book_id&&(target.parent_id||target.id)===root.id,'broken_thread');
  }
  return tables;
}
// Only write to separate drill_* tables. No live restore endpoint exists.
export async function restoreDrill(db,day,now=Date.now()){
  const tables=await readArchive(db,day);
  const statements=[],indices=[];
  for(const key of sections){
    const boardVisibility=key==='books'&&tables.books.some(row=>Object.hasOwn(row,'visible'));
    const table='drill_'+key+(boardVisibility?'_lite':''),cols=archiveFields[key].split(' ');
    if(boardVisibility){
      requireBackup(tables.books.every(b=>b.visible===0||b.visible===1),'invalid_visibility');
      cols.push('visible');
    }
    statements.push(db.prepare('CREATE TABLE IF NOT EXISTS '+table+' ('+cols.join(',')+', PRIMARY KEY('+cols[0]+'))'));
    statements.push(db.prepare('DELETE FROM '+table));
    const insert='INSERT INTO '+table+' SELECT '+cols.map(c=>"json_extract(j.value,'$."+c+"')").join(',')+' FROM json_each(?) j';
    let chunk=[],length=0;
    const flush=()=>{if(chunk.length)statements.push(db.prepare(insert).bind('['+chunk.join(',')+']'));chunk=[];length=0;};
    for(const row of tables[key]){
      const s=JSON.stringify(row);
      if(length+s.length>220000)flush();
      chunk.push(s);length+=s.length;
    }
    flush();indices.push(statements.length);
    statements.push(db.prepare('SELECT * FROM '+table+' ORDER BY 1'));
    // Discard temporary copies within the same transaction, including sensitive fields.
    statements.push(db.prepare('DELETE FROM '+table));
  }
  const restored=await db.batch(statements);
  for(const [i,k] of sections.entries()){
    const rows=restored[indices[i]].results;
    requireBackup(rows.length===tables[k].length&&rows.every((row,n)=>Object.keys(row).every(col=>row[col]===tables[k][n][col])),'restore_mismatch');
  }
  const result={day,at:now,comments:tables.comments.length,replies:tables.comments.filter(c=>c.parent_id).length,ops:tables.ops.length,deleted:tables.comments.filter(c=>c.deleted).length,purged:tables.comments.filter(c=>c.purged).length};
  await db.prepare("INSERT OR REPLACE INTO recovery_state VALUES('drill',?)").bind(JSON.stringify(result)).run();
  return result;
}

export async function archiveStatus(env){
  const db=env.READER_BACKUP;
  const rows=await env.P2_DB.prepare("SELECT key,value FROM reader_management WHERE key IN ('monitor','mailTest')").all();
  const settings=Object.fromEntries(rows.results.map(r=>[r.key,JSON.parse(r.value)]));
  const info={monitor:settings.monitor||{},mail:mailReady(env),mailTest:settings.mailTest||null};
  if(!db)return {...info,unavailable:true};
  try{
    await archiveTables(db);
    const [a,b,c]=await db.batch([
      db.prepare('SELECT day,at,bytes FROM daily ORDER BY day DESC'),
      db.prepare("SELECT data FROM recovery_state WHERE id='drill'"),
      db.prepare('SELECT COUNT(*) n FROM erased')
    ]);
    const archives=a.results.map(x=>({...x,date:backupDate(x.day)}));
    return {...info,archives,drill:JSON.parse(b.results[0]?.data||'null'),erased:c.results[0].n,size:a.meta?.size_after??null};
  }catch{return {...info,unavailable:true};}
}

function mailReady(env){
  return typeof env.READER_MAIL?.send==='function'&&[env.READER_FROM,env.READER_TO].every(a=>typeof a==='string'&&/^[^@\s,;<>]+@[^@\s,;<>]+$/.test(a));
}
const mailTime=ms=>new Date(ms+28800000).toISOString().slice(0,19).replace('T',' ');
async function notifyOwner(env,message,now,since){
  const text=[message+'。',...(since==null?[]:['首次偵測異常 '+mailTime(since)]),'通知時間 '+mailTime(now)+'（台北時間）',
    '請登入留言管理頁查看備份與同步狀態。',(env.release?.origin||'https://probe.example.invalid')+'/reader/admin'].join('\n');
  try{
    const result=await env.READER_MAIL.send({from:env.READER_FROM,to:env.READER_TO,subject:(env.release?'[guestbook] ':'[guestbook 隔離測試] ')+message,text});
    return typeof result?.messageId==='string'&&result.messageId.length>0;
  }catch{return false;}
}
export async function testOwnerMail(env,now=Date.now()){
  if(!mailReady(env))return {result:'disabled'};
  const claim=JSON.stringify({at:now,result:'pending'});
  const slot=await env.P2_DB.prepare(`INSERT INTO reader_management VALUES('mailTest',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE json_extract(value,'$.at')<=? RETURNING key`).bind(claim,now-600000).first();
  if(!slot)return {result:'cooldown'};
  const result=await notifyOwner(env,'站主通知測試信，無須處理',now)?'accepted':'failed';
  await env.P2_DB.prepare("UPDATE reader_management SET value=? WHERE key='mailTest' AND value=?").bind(JSON.stringify({at:now,result}),claim).run();
  return {result};
}

// Only retry while the notification still describes the current incident.
export async function checkAlarm(env,old,failed,label,now){
  const state={since:failed?(old?.since??now):null,sent:!!old?.sent};
  if(old?.lastMail)state.lastMail=old.lastMail;
  const alert=failed&&now-state.since>=300000;
  if((alert&&!state.sent)||(!failed&&state.sent)){
    state.pending=true;
    state.incident=old?.incident??old?.since??state.since;
    if(old?.retryAt>now)return {...state,retryAt:old.retryAt,attempts:old.attempts};
    if(mailReady(env)){
      const accepted=await notifyOwner(env,label+(alert?'持續異常':'已恢復'),now,state.incident);
      state.lastMail={at:now,alert,accepted};
      if(accepted){
        state.sent=alert;state.pending=false;delete state.incident;
      }else{
        state.attempts=Math.min(5,(old?.attempts||0)+1);
        state.retryAt=now+Math.min(15,2**(state.attempts-1))*60000;
      }
    }
  }
  return state;
}
export async function archiveTick(env,sync,now=Date.now()){
  const db=env.P2_DB,backup=env.READER_BACKUP,day=backupDay(now);
  const row=sync?.monitor?null:await db.prepare("SELECT value FROM reader_management WHERE key='monitor'").first();
  const old=sync?.monitor??JSON.parse(row?.value||'{}'),state={...old};
  if(!backup||old.completed!==day||old.backup?.since!=null||old.backup?.pending){
    try{
      await archiveTables(backup);
      await backup.batch([
        backup.prepare('DELETE FROM daily WHERE day<=?').bind(day-30),
        backup.prepare('DELETE FROM chunks WHERE day<=?').bind(day-30)
      ]);
      if(old.completed!==day&&(!await backup.prepare('SELECT day FROM daily WHERE day=?').bind(day).first()||old.backup?.since!=null))await writeArchive(env,now);
      await readArchive(backup,day);
      state.completed=day;
      state.backup=await checkAlarm(env,old.backup,false,'每日備份',now);
    }catch{delete state.completed;state.backup=await checkAlarm(env,old.backup,true,'每日備份',now);}
  }
  if(sync){
    const failed=!!sync.errors.length||!!await db.prepare('SELECT 1 FROM reader_mirrors WHERE error IS NOT NULL LIMIT 1').first();
    state.notion=await checkAlarm(env,old.notion,failed,'Notion 同步',now);
  }
  if(JSON.stringify(old)!==JSON.stringify(state))await db.prepare("INSERT OR REPLACE INTO reader_management VALUES('monitor',?)").bind(JSON.stringify(state)).run();
}
