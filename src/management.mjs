import {site} from './site.mjs';
import {authHash,authRandom} from './auth-core.mjs';
import {readerUuid,readerLength,readerTestParent,registeredBook} from './reader-core.mjs';
import {archiveTables} from './recovery.mjs';

export class ManagementError extends Error {constructor(message,status=400){super(message);this.status=status;}}
const fail=(message,status)=>{throw new ManagementError(message,status);};
function rich(value){
  const parts=[];let chunk='';
  for(const character of String(value)){
    if(chunk.length+character.length>1900){parts.push({type:'text',text:{content:chunk}});chunk='';}
    chunk+=character;
  }
  if(chunk)parts.push({type:'text',text:{content:chunk}});
  return parts;
}
function text(property){
  const items=property?.rich_text||property?.title;
  if(!items?.length)return '';
  if(items.length===1)return items[0].plain_text??items[0].text?.content??'';
  return items.map(x=>x.plain_text??x.text?.content??'').join('');
}
const title='讀者留言管理｜隔離測試';
// Notion 2026-12-01 lists only titles unless properties are explicitly requested.
const listProperties=['title','劇透','未讀','站主','已編輯','同步版本','狀態','讀者原文','留言ID','文章ID','暱稱','回覆對象','同步狀態'];
const queryFields=listProperties.map(name=>'filter_properties='+encodeURIComponent(name)).join('&');
export async function managementTables(db){await db.batch([
  db.prepare('CREATE TABLE IF NOT EXISTS reader_sync_events (seq INTEGER PRIMARY KEY AUTOINCREMENT,comment_id TEXT,version INTEGER,trigger_name TEXT,at INTEGER)'),
  db.prepare('CREATE INDEX IF NOT EXISTS reader_ops_target ON reader_ops(target,field,seq)'),
  db.prepare('CREATE TABLE IF NOT EXISTS reader_management (key TEXT PRIMARY KEY,value TEXT NOT NULL)'),
  db.prepare('CREATE TABLE IF NOT EXISTS reader_mirrors (comment_id TEXT PRIMARY KEY,page_id TEXT UNIQUE,version INTEGER NOT NULL DEFAULT -1,snapshot TEXT,pending TEXT,error TEXT,mirrored_at INTEGER,warning TEXT)'),
  db.prepare('CREATE TABLE IF NOT EXISTS reader_sync_lock (id TEXT PRIMARY KEY,owner TEXT NOT NULL,expires INTEGER NOT NULL)'),
]);}
async function meta(db,key,value){if(value!==undefined){await db.prepare('INSERT INTO reader_management(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key,JSON.stringify(value)).run();return value;}const row=await db.prepare('SELECT value FROM reader_management WHERE key=?').bind(key).first();return row?JSON.parse(row.value):null;}
async function lock(db,fn){
  const owner=authRandom();
  // Only retry acquiring the lease. Never replay a mutation or mint a new operation ID.
  for(const delay of [0,150,350,700,1200]){
    if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
    const now=Date.now();
    const row=await db.prepare("INSERT INTO reader_lock(id,owner,expires) VALUES('write',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE reader_lock.expires<? RETURNING owner").bind(owner,now+45000,now).first();
    if(row?.owner!==owner)continue;
    try{return await fn();}
    finally{await db.prepare("DELETE FROM reader_lock WHERE id='write' AND owner=?").bind(owner).run();}
  }
  fail('busy_retry_same_request',423);
}

async function finishPurge(db,e){
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO reader_ops(id,field,target,value,digest,actor,source,created_at) VALUES(?,'purge',?,1,'',?,?,?)").bind(e.operation,e.id,e.actor,e.source,e.at),
    db.prepare("UPDATE reader_comments SET deleted=1,purged=1,unread=0,content='',nickname='',display_id='',author_hash='',ip_hash='',digest='',edited_at=NULL,spoiler=? WHERE id=?").bind(e.spoiler,e.id),
    db.prepare("UPDATE reader_ops SET value=0,digest='' WHERE (field='content' AND target=?) OR (field='reply' AND id=?)").bind(e.id,e.id),
    db.prepare("UPDATE reader_reports SET detail='' WHERE comment_id=?").bind(e.id),
    db.prepare("UPDATE reader_mirrors SET pending=NULL,warning=NULL,version=-1 WHERE comment_id=?").bind(e.id)
  ]);
}
export async function reconcileErased(env){
  if(!env.READER_BACKUP)return;
  const records=(await env.READER_BACKUP.prepare('SELECT * FROM erased').all()).results;
  if(!records.length)return;
  const pending=await env.P2_DB.prepare('SELECT id FROM reader_comments WHERE purged=0 AND id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(records.map(e=>e.id))).all();
  for(const r of pending.results)await lock(env.P2_DB,()=>finishPurge(env.P2_DB,records.find(e=>e.id===r.id)));
}
export async function managementAction(env,body,actor){
  const db=env.P2_DB;
  if(!readerUuid(body.operationId)||!['deleted','spoiler','unread','enabled','paused','block','reply','content','purge','reviewed'].includes(body.field))fail('invalid_admin_action');
  return lock(db,async()=>{
    let target=String(body.target||''),value=body.value,row;
    if(body.field==='paused')target='global';
    if(body.field==='enabled'&&!await db.prepare('SELECT book_id FROM reader_books WHERE book_id=?').bind(target).first())fail('unknown_book',404);
    if(body.field==='enabled'&&await db.prepare('SELECT 1 FROM reader_management WHERE key=?').bind('book:'+target).first())fail('use_notion_checkbox',409);
    if(!['paused','enabled'].includes(body.field)){row=await db.prepare('SELECT * FROM reader_comments WHERE id=?').bind(target).first();if(!row)fail('unknown_comment',404);}
    if(body.field==='purge'){
      if(!row.deleted||value!=='永久清除 '+row.id.slice(0,8))fail('purge_confirmation_required',409);
      if(row.purged)return {saved:true,duplicate:true};
      if(!env.READER_BACKUP)fail('missing_backup',503);
      if(await db.prepare('SELECT id FROM reader_ops WHERE id=?').bind(body.operationId).first())fail('request_id_conflict',409);
      const vault=env.READER_BACKUP;
      await archiveTables(vault);
      const latest=await db.prepare("SELECT id FROM reader_ops WHERE target=? AND field='deleted' ORDER BY seq DESC LIMIT 1").bind(target).first();
      if(!latest||body.deletion!==latest.id)fail('stale_deletion',409);
      // Commit the independent tombstone before redacting any source rows.
      await vault.prepare('INSERT INTO erased VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING').bind(target,Date.now(),row.spoiler,body.operationId,actor.email,body.source==='notion'?'notion':'admin').run();
      await finishPurge(db,await vault.prepare('SELECT * FROM erased WHERE id=?').bind(target).first());
      return {saved:true,id:target};
    }
    if(row?.purged&&body.field!=='reply')fail('comment_purged',409);
    if(body.field==='block'){if(row.owner||![0,1800,86400,604800].includes(value))fail('invalid_block');target=row.author_hash;}
    else if(body.field==='reviewed'){
      if(!Number.isSafeInteger(value)||value<=0||!await db.prepare('SELECT 1 FROM reader_reports WHERE comment_id=? AND seq=?').bind(target,value).first())fail('invalid_report_version',409);
    }else if(['reply','content'].includes(body.field)){
      if(typeof value!=='string'||!value.trim()||readerLength(value)>1000)fail('invalid_reply_content');
      if(body.field==='content'&&!row.owner)fail('reader_original_immutable',403);
    }else if(typeof value!=='boolean')fail('invalid_admin_value');
    const digest=await authHash(JSON.stringify({field:body.field,target,value}));
    const previous=await db.prepare('SELECT * FROM reader_ops WHERE id=?').bind(body.operationId).first();
    if(previous){if(previous.digest!==digest)fail('request_id_conflict',409);return {saved:true,duplicate:true,sequence:previous.seq};}
    if(body.source==='notion'&&Number.isInteger(body.observedVersion)){
      const newer=await db.prepare('SELECT seq FROM reader_ops WHERE target=? AND field=? AND seq>? ORDER BY seq DESC LIMIT 1').bind(target,body.field,body.observedVersion).first();
      if(newer)fail('newer_action',409);
    }
    const stored=body.field==='block'?(value?Date.now()+value*1000:0):typeof value==='boolean'?Number(value):value;
    const op=db.prepare('INSERT INTO reader_ops(id,field,target,value,digest,actor,source,created_at) VALUES(?,?,?,?,?,?,?,?)').bind(body.operationId,body.field,target,stored,digest,actor.email,body.source==='notion'?'notion':'admin',Date.now());
    // Acknowledge the last report actually seen, never a later one that arrived in transit.
    if(body.field==='reviewed'){await op.run();return {saved:true,id:target};}
    let mutation;
    if(body.field==='block')mutation=db.prepare('INSERT INTO reader_blocks(author_hash,until_at) VALUES(?,?) ON CONFLICT(author_hash) DO UPDATE SET until_at=excluded.until_at').bind(target,stored);
    else if(body.field==='paused')mutation=db.prepare("UPDATE reader_settings SET paused=? WHERE id='global'").bind(stored);
    else if(body.field==='enabled')mutation=db.prepare('UPDATE reader_books SET enabled=? WHERE book_id=?').bind(stored,target);
    else if(body.field==='reply')mutation=db.prepare('INSERT INTO reader_comments(id,book_id,parent_id,reply_to_id,nickname,content,author_hash,ip_hash,display_id,created_at,spoiler,owner,unread,digest) VALUES(?,?,?,?,?,?,?,?,?,?,0,1,0,?)').bind(body.operationId,row.book_id,row.parent_id||row.id,row.id,site.ownerName,value,'owner:'+actor.email,'owner','',Date.now(),digest);
    else if(body.field==='content')mutation=db.prepare('UPDATE reader_comments SET content=?,edited_at=? WHERE id=? AND owner=1').bind(value,Date.now(),target);
    else mutation=db.prepare('UPDATE reader_comments SET '+body.field+'=? WHERE id=?').bind(stored,target);
    await db.batch([op,mutation]);return {saved:true,id:body.field==='reply'?body.operationId:target};
  });
}

export async function notion(env,path,method='GET',body){
  // One sync worker at a time; keep below the Notion sustained request limit.
  await new Promise(resolve=>setTimeout(resolve,350));
  const response=await fetch('https://api.notion.com/v1/'+path,{method,redirect:'manual',cache:'no-store',headers:{Authorization:'Bearer '+env.NOTION_TOKEN,'Notion-Version':'2026-12-01','Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
  if(!response.ok)fail('notion_'+response.status,503);return response.json();
}
export async function managementSetup(env,origin){
  const db=env.P2_DB;let config=await meta(db,'config');if(config)return config;
  const parent=await notion(env,'pages/'+readerTestParent);
  if(parent.public_url!==null||parent.in_trash)fail('private_parent_required',403);
  const children=await notion(env,'blocks/'+readerTestParent+'/children?page_size=100');
  const existing=children.results.find(x=>x.type==='child_database'&&x.child_database.title===title);
  const database=existing?await notion(env,'databases/'+existing.id):await notion(env,'databases','POST',{parent:{type:'page_id',page_id:readerTestParent},title:rich(title),is_inline:true,initial_data_source:{properties:{
    Name:{title:{}},留言ID:{rich_text:{}},文章ID:{rich_text:{}},讀者原文:{rich_text:{}},暱稱:{rich_text:{}},回覆對象:{rich_text:{}},站主:{checkbox:{}},已編輯:{checkbox:{}},
    狀態:{select:{options:[{name:'顯示'},{name:'已刪除'}]}},未讀:{checkbox:{}},劇透:{checkbox:{}},留言時間:{date:{}},同步版本:{number:{}},同步狀態:{rich_text:{}}
  }}});
  if(!database.data_sources?.[0]?.id)fail('missing_data_source',503);
  config={databaseId:database.id,dataSourceId:database.data_sources[0].id,origin};await meta(db,'config',config);return config;
}
const desiredState=row=>({deleted:!!row.deleted,unread:!!row.unread,spoiler:!!row.spoiler});
const remoteState=page=>({deleted:page.properties.狀態.select?.name==='已刪除',unread:page.properties.未讀.checkbox,spoiler:page.properties.劇透.checkbox,trash:page.in_trash});
const properties=(row,status)=>({
  Name:{title:rich(row.book_title+' · '+row.nickname+' · '+row.id.slice(0,8))},
  留言ID:{rich_text:rich(row.id)},文章ID:{rich_text:rich(row.book_id)},讀者原文:{rich_text:rich(row.content)},
  暱稱:{rich_text:rich(row.nickname)},回覆對象:{rich_text:rich(row.reply_to_id||'')},
  站主:{checkbox:!!row.owner},已編輯:{checkbox:!!row.edited_at},狀態:{select:{name:row.deleted?'已刪除':'顯示'}},
  未讀:{checkbox:!!row.unread},劇透:{checkbox:!!row.spoiler},同步版本:{number:row.v},同步狀態:{rich_text:rich(status)},
  留言時間:{date:{start:new Date(row.created_at).toISOString()}}
});
const selectRows=`SELECT c.id,c.seq,c.book_id,c.nickname,c.content,c.reply_to_id,c.owner,c.edited_at,c.created_at,c.deleted,c.purged,c.spoiler,c.unread,
 b.title book_title,m.page_id,m.snapshot,m.warning,m.version,m.pending,m.error,
 coalesce((SELECT max(seq) FROM reader_ops o WHERE o.target=c.id OR (o.field='reply' AND o.id=c.id)),0) v
 FROM reader_comments c JOIN reader_books b ON b.book_id=c.book_id LEFT JOIN reader_mirrors m ON m.comment_id=c.id`;
async function syncOne(env,config,row,page,trigger,stats){
  const db=env.P2_DB,id=row.id;
  const current=()=>db.prepare(selectRows+' WHERE c.id=?').bind(id).first();
  if(!row.page_id){
    const matches=await notion(env,'data_sources/'+config.dataSourceId+'/query','POST',{filter:{property:'留言ID',rich_text:{equals:id}},page_size:2});
    if(matches.results.length>1)fail('duplicate_page',409);
    const embed=config.origin+'/reader/admin?surface=notion&comment='+id;
    page=matches.results[0]||await notion(env,'pages','POST',{
      parent:{type:'data_source_id',data_source_id:config.dataSourceId},properties:properties(row,'已同步'),
      children:[{object:'block',type:'paragraph',paragraph:{rich_text:rich('可直接勾選未讀、劇透或切換狀態。請用下方操作區發表及修改站主回覆。')}},{object:'block',type:'embed',embed:{url:embed}}]
    });
    row.page_id=page.id;
    await db.prepare('INSERT INTO reader_mirrors(comment_id,page_id) VALUES(?,?) ON CONFLICT(comment_id) DO UPDATE SET page_id=excluded.page_id').bind(id,page.id).run();
  }
  // Query results can be partial. Missing checkbox data must never mean "unchecked".
  const complete=p=>typeof p?.in_trash==='boolean' && ['劇透','未讀','站主','已編輯'].every(k=>typeof p.properties?.[k]?.checkbox==='boolean')
    && ['同步版本','狀態','讀者原文','留言ID','文章ID','暱稱','回覆對象','同步狀態'].every(k=>p.properties?.[k]);
  if(!complete(page)){
    stats.supplemental++;
    page=await notion(env,'pages/'+row.page_id);
  }
  if(!complete(page))fail('partial_management_page',503);
  if(page.id!==row.page_id||page.parent?.data_source_id!==config.dataSourceId||page.public_url!==null)fail('unexpected_management_page',403);
  const remote=remoteState(page),baseline=row.snapshot?JSON.parse(row.snapshot):remote;
  // Compare every mirrored field before taking the idle path. Notion edit times
  // alone cannot distinguish several checkbox changes within the same minute.
  const p=page.properties;
  if(row.snapshot&&!row.pending&&!row.error&&!row.purged&&row.version===row.v&&p.同步版本.number===row.v
    && !remote.trash&&!baseline.trash&&remote.deleted===baseline.deleted&&remote.deleted===!!row.deleted
    && remote.spoiler===baseline.spoiler&&remote.spoiler===!!row.spoiler
    && remote.unread===baseline.unread&&remote.unread===!!row.unread
    && p.狀態.select?.name===(row.deleted?'已刪除':'顯示')
    && p.站主.checkbox===!!row.owner&&p.已編輯.checkbox===!!row.edited_at
    && text(p.讀者原文)===row.content&&text(p.留言ID)===id&&text(p.文章ID)===row.book_id
    && text(p.暱稱)===row.nickname&&text(p.回覆對象)===(row.reply_to_id||'')
    && text(p.同步狀態)===(row.warning||'已同步')){
    stats.unchanged++;
    return;
  }
  const lastPatch=row.pending?JSON.parse(row.pending):null;
  // A lost PATCH response may already be visible in Notion. It is never a new human action.
  const echoed=lastPatch && page.properties.同步版本.number===lastPatch.v && lastPatch.state;
  const base=echoed||baseline;
  let warning=row.warning;
  if(!row.owner&&!row.purged&&text(page.properties.讀者原文)!==row.content)warning='讀者原文曾被修改，已還原';
  const changes=[];
  for(const field of ['deleted','unread','spoiler']){
    if(row.purged)break;
    let value=remote[field];
    if(field==='deleted'&&remote.trash!==base.trash)value=remote.trash;
    else if(value===base[field])continue;
    changes.push({field,value});
  }
  for(const {field,value} of changes){
    try{
      await managementAction(env,{field,target:id,value,source:'notion',operationId:crypto.randomUUID(),observedVersion:echoed?lastPatch.v:row.version},
        {email:'notion:'+(page.last_edited_by?.id||'private')});
    }catch(error){if(error.message!=='newer_action')throw error;warning='同欄位有較新的操作，已保留操作區結果，請確認';}
  }
  if(changes.length)row=await current();
  let trash=remote.trash&&!!row.deleted&&!row.purged;
  if(remote.trash&&!trash)page=await notion(env,'pages/'+row.page_id,'PATCH',{in_trash:false});
  const state=trash?remote:{...desiredState(row),trash:false};
  const status=row.purged?'已永久清除':warning||'已同步';
  const props=properties(row,status);
  if(!trash){
    if(text(page.properties.讀者原文)===row.content)delete props.讀者原文;
    if(text(page.properties.留言ID)===id)delete props.留言ID;
    if(text(page.properties.文章ID)===row.book_id)delete props.文章ID;
    if(text(page.properties.暱稱)===row.nickname)delete props.暱稱;
    if(text(page.properties.回覆對象)===(row.reply_to_id||''))delete props.回覆對象;
    if(page.properties.同步版本.number===row.v&&!changes.length)delete props.同步版本;
    if(text(page.properties.同步狀態)===status)delete props.同步狀態;
    if(page.properties.已編輯.checkbox===!!row.edited_at)delete props.已編輯;
    if(page.properties.站主.checkbox===!!row.owner)delete props.站主;
    if(remote.unread===state.unread)delete props.未讀;
    if(page.properties.狀態.select?.name===props.狀態.select.name)delete props.狀態;
    if(remote.spoiler===state.spoiler)delete props.劇透;
    if(row.purged)props.Name={title:rich('已永久清除 · '+id.slice(0,8))};
    if(!row.purged||text(page.properties.Name)==='已永久清除 · '+id.slice(0,8))delete props.Name;
    delete props.留言時間;
    if(Object.keys(props).length){
      await db.prepare('UPDATE reader_mirrors SET pending=? WHERE comment_id=?').bind(JSON.stringify({state,v:row.v}),id).run();
      await notion(env,'pages/'+row.page_id,'PATCH',{properties:props});
    }
  }
  if(!row.snapshot||row.version!==row.v||row.pending||row.error||changes.length||warning!==row.warning){
    await db.batch([
      db.prepare('UPDATE reader_mirrors SET snapshot=?,version=?,warning=?,pending=NULL,error=NULL,mirrored_at=? WHERE comment_id=?').bind(JSON.stringify(state),row.v,warning||null,Date.now(),id),
      db.prepare('INSERT INTO reader_sync_events(comment_id,version,trigger_name,at) VALUES(?,?,?,?)').bind(id,row.v,trigger,Date.now())
    ]);
  }
}

async function syncBatch(db,nonce,start,focus){
  // Acquire the lease and read its consistent input in one transaction.
  return db.batch([
    db.prepare("INSERT INTO reader_sync_lock(id,owner,expires) VALUES('sync',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE reader_sync_lock.expires<? RETURNING owner").bind(nonce,start+45000,start),
    db.prepare("SELECT key,value FROM reader_management WHERE key IN ('config','scanCursor','monitor','lastQueue','catalog')"),
    focus?db.prepare(selectRows+' WHERE c.id=?').bind(focus):db.prepare(selectRows+` ORDER BY
      CASE WHEN m.error IS NULL AND (m.page_id IS NULL OR m.version<>v) THEN 0 ELSE 1 END,
      (c.seq>coalesce((SELECT CAST(value AS INTEGER) FROM reader_management WHERE key='scanCursor'),0)) DESC,c.seq LIMIT 25`)
  ]);
}
export async function managementSync(env,trigger='cron',focus=null){
  const db=env.P2_DB;
  const nonce=crypto.randomUUID(),start=Date.now();
  let batch;
  try{batch=await syncBatch(db,nonce,start,focus);}
  catch(error){
    if(!String(error.message).includes('no such table'))throw error;
    await managementTables(db);
    batch=await syncBatch(db,nonce,start,focus);
  }
  if(batch[0].results[0]?.owner!==nonce)return;
  const result={trigger,start,errors:[],synced:0,supplemental:0,unchanged:0};
  const finish=[];
  try{
    // Rotate inspections independently of mirrored_at, which only records actual syncs.
    // Otherwise 25 unchanged pages can permanently hide a later trash/restore.
    const settings=Object.fromEntries(batch[1].results.map(x=>[x.key,JSON.parse(x.value)]));
    const config=settings.config;if(!config)return;
    const cursor=focus?0:settings.scanCursor||0;
    const rows=batch[2].results;
    Object.defineProperty(result,'monitor',{value:settings.monitor||{}});
    Object.defineProperty(result,'lastQueue',{value:settings.lastQueue||0});
    Object.defineProperty(result,'catalog',{value:settings.catalog});
    if(env.release){
      const r=env.release;
      if(config.dataSourceId!==r.managementSource||config.databaseId!==r.managementDatabase||config.origin!==r.origin)fail('management_scope_mismatch',403);
      const database=await notion(env,'databases/'+config.databaseId);
      if(database.public_url!==null||database.in_trash!==false||database.parent?.page_id!==r.managementParent||!database.data_sources?.some(s=>s.id===r.managementSource))fail('private_management_required',403);
      const parent=await notion(env,'pages/'+r.managementParent);
      if(parent.public_url!==null||parent.in_trash!==false||parent.id!==r.managementParent)fail('private_management_required',403);
    }
    const pages=new Map();
    if(!focus && rows.some(r=>r.page_id)){
      const remote=await notion(env,'data_sources/'+config.dataSourceId+'/query?'+queryFields,'POST',{page_size:100,result_type:'page'});
      for(const p of remote.results)if(p.properties?.劇透&&p.properties?.未讀)pages.set(p.id,p);
    }
    let created=0,inspected=cursor;
    for(const row of rows){
      if(Date.now()-start>17000)break;
      if(!await registeredBook(env,row.book_id)){result.errors.push({id:row.id,error:'unexpected_book'});continue;}
      if(!row.page_id&&created>=5)continue;
      if(row.error||row.version===row.v)inspected=row.seq;
      if(!row.page_id)created++;
      try{
        await syncOne(env,config,row,pages.get(row.page_id),trigger,result);
        result.synced++;
      }catch(e){
        const error=e instanceof ManagementError?e.message:e.name+' '+String(e.message).replace(/[^a-zA-Z0-9 _.'()]/g,'').slice(0,72);
        result.errors.push({id:row.id,error});
        await db.prepare('INSERT INTO reader_mirrors(comment_id,error) VALUES(?,?) ON CONFLICT(comment_id) DO UPDATE SET error=excluded.error').bind(row.id,error).run();
        if(error==='notion_429')break;
      }
    }
    if(!focus&&inspected!==cursor&&(rows.length===25||result.synced<rows.length))finish.push(db.prepare("INSERT OR REPLACE INTO reader_management VALUES('scanCursor',?)").bind(String(inspected)));
  }catch(e){result.errors.push({error:e instanceof ManagementError?e.message:'sync_error'});}
  finally{
    result.finishedAt=Date.now();
    if(trigger==='cron')finish.push(db.prepare("INSERT OR REPLACE INTO reader_management VALUES('lastCron',?)").bind(String(result.finishedAt)));
    if(trigger==='queue'&&!result.errors.length)finish.push(db.prepare("INSERT OR REPLACE INTO reader_management VALUES('lastQueue',?)").bind(String(result.finishedAt)));
    finish.push(db.prepare("INSERT OR REPLACE INTO reader_management VALUES('lastSync',?)").bind(JSON.stringify(result)),
      db.prepare("DELETE FROM reader_sync_lock WHERE id='sync' AND owner=?").bind(nonce));
    await db.batch(finish);
  }
  return result;
}
export async function managementStatus(env){
  const db=env.P2_DB;
  const mirrors=(await db.prepare(`SELECT m.comment_id,m.page_id,m.version,m.error,m.warning,m.mirrored_at,
    (SELECT trigger_name FROM reader_sync_events WHERE comment_id=m.comment_id ORDER BY seq DESC LIMIT 1) via,
    (SELECT coalesce(max(seq),0) FROM reader_ops o WHERE o.target=m.comment_id OR (o.field='reply' AND o.id=m.comment_id)) desired
    FROM reader_mirrors m`).all()).results;
  const logs=await db.prepare('SELECT seq,source,field,target,created_at,id FROM reader_ops ORDER BY seq DESC LIMIT 60').all();
  const settings=await db.prepare("SELECT key,value FROM reader_management WHERE key IN ('config','lastSync','lastCron','lastQueue')").all();
  const state=Object.fromEntries(settings.results.map(r=>[r.key,JSON.parse(r.value)]));
  const checked=Date.now();
  return {config:state.config??null,lastSync:state.lastSync??null,mirrors,log:logs.results,
    mainBytes:logs.meta?.size_after??null,checked,lastCron:state.lastCron??null,lastQueue:state.lastQueue??null};
}
