// One-off, private job. Only the D1 console can start or advance a stage.
// No HTTP handler. The consumer never accepts a page ID from a message.
import {notion} from './management.mjs';
import {catalogChildren,catalogFields,catalogMatch,catalogName,catalogSet,checkLayout,validCatalogPage} from './catalog.mjs';
import {readerBook,readerUuid} from './reader-core.mjs';
import {authHash} from './auth-core.mjs';

const key='retro:v1',kind='retro-v1';
const active=['scan','sample','run','audit','rollback'];
const ensure=(test,code)=>{if(!test)throw Error(code);};
const get=async(db,k)=>JSON.parse((await db.prepare('SELECT value FROM reader_management WHERE key=?').bind(k).first())?.value??'null');
const put=(db,k,data)=>db.prepare('INSERT OR REPLACE INTO reader_management VALUES(?,?)').bind(k,JSON.stringify(data)).run();
const enqueue=(env,delaySeconds)=>env.READER_POLL.send({kind},{delaySeconds});
export async function wake(env){
  const j=await get(env.P2_DB,key);
  if(j&&active.includes(j.mode)&&(!j.next||j.next<=Date.now()))await enqueue(env,0);
}
export const isJob=m=>m.body?.kind===kind;
function published(p,r,id,cutoff){
  const u=typeof p?.public_url==='string'&&URL.parse(p.public_url);
  return readerUuid(id)&&id!==r.pilot&&validCatalogPage(p,r,id)&&p.parent.database_id===r.database&&
    Date.parse(p.created_time)<Date.parse(cutoff)&&u&&u.origin===r.publicOrigin&&!u.username&&!u.password;
}
const board=(b,r)=>catalogMatch(b,r.origin)||b.type==='embed'&&[r.origin+'/reader/layout-preview',
  'https://probe.example.invalid/reader/layout-preview'].includes(b.embed?.url);
// Compare original top-level block IDs, order, type and text without retaining the text.
const signature=blocks=>authHash(JSON.stringify(blocks.map(b=>[b.id,b.type,b[b.type]?.rich_text?.map(t=>t.plain_text)])));
const status=p=>p.properties.留言區狀態.select?.name??null;
const flag=p=>p.properties.開放留言.checkbox;
const props=(checkbox,name)=>({properties:{開放留言:{checkbox},留言區狀態:{select:name?{name}:null}}});
const recordKey=id=>'retroPage:'+id;
async function inventory(env,j,api){
  const cutoff=env.newBooksFrom;
  const r=env.release,db=env.P2_DB;
  await checkLayout(api,r.template,Date.now(),r);
  const enrolled=new Set((await db.prepare('SELECT book_id FROM reader_books').all()).results.map(x=>x.book_id));
  let cursor,seen=new Set(),ids=[],other=0,existing=0,total=0;
  do{
    const a=await api('data_sources/'+r.source+'/query?'+catalogFields,'POST',{
      filter:{timestamp:'created_time',created_time:{before:cutoff}},page_size:100,result_type:'page',
      sorts:[{timestamp:'created_time',direction:'ascending'}],...(cursor?{start_cursor:cursor}:{})});
    ensure(Array.isArray(a.results)&&typeof a.has_more==='boolean'&&(!a.has_more||a.next_cursor&&cursor!==a.next_cursor),'incomplete_list');
    for(const p of a.results){
      const id=readerBook(p.id);
      ensure(readerUuid(id)&&!seen.has(id)&&p.parent?.data_source_id===r.source&&p.parent.database_id===r.database&&
        Date.parse(p.created_time)<Date.parse(cutoff),'invalid_list');
      seen.add(id);total++;
      if(enrolled.has(id)||id===r.pilot)existing++;
      else if(!published(p,r,id,env.newBooksFrom)||p.properties?.開放留言?.checkbox!==true)other++;
      else ids.push(id);
    }
    cursor=a.has_more?a.next_cursor:null;
    ensure(total<1000,'list_limit');
  }while(cursor);
  Object.assign(j,{total,existing,other,ids,count:ids.length,at:0,done:0,skipped:0,mode:'review'});
}
async function processPage(env,id,api,j){
  const db=env.P2_DB,r=env.release,k=recordKey(id),path='pages/'+id;
  const children=()=>catalogChildren(api,id,Date.now());
  const url=r.origin+'/reader?book='+id,placeholder=r.origin+'/reader/layout-preview';
  let log=await get(db,k);
  if(log?.state==='done'&&j.mode!=='audit'&&j.mode!=='rollback')return 'done';
  if(log?.state==='skipped')return 'skipped';
  const save=async state=>{log.state=state;log.time=Date.now();await put(db,k,log);};
  const skip=async reason=>{log={reason};await save('skipped');return 'skipped';};
  const read=async()=>{
    const page=await api(path);
    ensure(published(page,r,id,env.newBooksFrom),'not_published');
    ensure(typeof page.properties?.開放留言?.checkbox==='boolean'&&page.properties?.留言區狀態?.type==='select','invalid_fields');
    return page;
  };
  let p=await api(path);
  if(!log&&!published(p,r,id,env.newBooksFrom))return skip('not_published');
  ensure(published(p,r,id,env.newBooksFrom),'not_published');
  ensure(typeof p.properties?.開放留言?.checkbox==='boolean'&&p.properties?.留言區狀態?.type==='select','invalid_fields');
  if(!log&&!flag(p))return skip('disabled');
  ensure(flag(p),'disabled');
  const title=catalogName(p);
  let blocks=await children();
  if(!log){
    if(blocks.some(b=>board(b,r))||await db.prepare('SELECT 1 FROM reader_books WHERE book_id=?').bind(id).first())return skip('existing');
    ensure(!await get(db,'layout:'+id),'layout_in_progress');
    ensure(!p.is_locked,'locked');
    const hash=await signature(blocks);
    log={hash,n:blocks.length,title,enabled:flag(p),status:status(p),batch:j.at<3?0:1+Math.floor((j.at-3)/10)};
    ensure(j.mode==='sample'||j.mode==='run','unexpected_mode');
    await save('requested');
    // Never repeat an ambiguous template merge. A resumed job looks up its exact block.
    await api(path,'PATCH',{template:{type:'template_id',template_id:r.template}});
    // Notion applies the template asynchronously. Poll only the block list.
    for(let attempt=0;attempt<3;attempt++){
      blocks=await children();
      if(blocks.length!==log.n)break;
    }
  }
  ensure(log.title===title,'title_changed');
  if(log.state==='requested'&&blocks.length===log.n)throw Error('template_pending');
  const verify=async list=>{
    ensure(list.length===log.n+1&&await signature(list.slice(0,-1))===log.hash,'original_changed');
    const b=list.at(-1);
    ensure(b.type==='embed'&&readerUuid(b.id)&&(!log.block||b.id===log.block)&&!b.archived&&!b.in_trash&&
      !b.has_children&&!b.embed.caption?.length&&[placeholder,url].includes(b.embed.url),'unexpected_embed');
    return b;
  };
  let b=await verify(blocks);
  if(j.mode==='audit'){
    ensure(log.state==='done'&&b.embed.url===url&&status(p)==='已建立'&&flag(p),'audit_changed');
    return 'verified';
  }
  if(j.mode==='rollback'){
    ensure(log.block===b.id&&log.state==='done'&&b.embed.url===url&&flag(p)&&status(p)==='已建立','rollback_conflict');
    await api(path,'PATCH',props(log.enabled,log.status));
    await api('blocks/'+b.id,'DELETE');
    ensure(await signature(await children())===log.hash,'rollback_check');
    await catalogSet(db,id,title,false);
    await save('reverted');return 'reverted';
  }
  if(!log.block){log.block=b.id;await save('found');}
  if(b.embed.url===placeholder){
    ensure(log.state==='found','state_mismatch');
    p=await read();
    ensure(catalogName(p)===title&&flag(p)===log.enabled&&status(p)===log.status,'page_changed');
    const result=await api('blocks/'+b.id,'PATCH',{embed:{url}});
    ensure(result.id===b.id&&result.embed?.url===url,'embed_update');
    b=await verify(await children());
  }
  ensure(b.embed.url===url,'embed_unconfirmed');
  if(log.state==='found'){
    p=await read();
    ensure(flag(p)&&status(p)===log.status&&catalogName(p)===title,'page_changed');
    await save('activating');
    p=await api(path,'PATCH',{properties:{留言區狀態:{select:{name:'已建立'}}}});
    if(!p.properties?.開放留言||!p.properties?.留言區狀態||!p.public_url)p=await read();
  }else if(log.state==='activating'&&!flag(p))throw Error('check_switch');
  ensure(published(p,r,id,env.newBooksFrom)&&catalogName(p)===title&&flag(p)===true&&status(p)==='已建立','activation_unconfirmed');
  await catalogSet(db,id,title,true,[r.source,env.newBooksFrom]);
  await save('done');
  return 'done';
}

export async function retro(env,api=notion.bind(null,env)){
  const db=env.P2_DB,r=env.release,owner=crypto.randomUUID(),start=Date.now();
  ensure(env.newBooksFrom&&r&&r.database===env.BOOK_DATABASE&&r.source===env.BOOK_SOURCE&&r.origin===env.PUBLIC_ORIGIN,'wrong_scope');
  const lock=await db.prepare("INSERT INTO reader_sync_lock VALUES('retro',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE reader_sync_lock.expires<? RETURNING owner").bind(owner,start+180000,start).first();
  if(lock?.owner!==owner)return;
  let delay=null;
  try{
    const j=await get(db,key);
    if(!j||!active.includes(j.mode)||j.next>start)return;
    const mode=j.mode;
    try{
      if(mode==='scan')await inventory(env,j,api);
      else{
        ensure(j.ids?.length===j.count&&Number.isInteger(j.at)&&j.at>=0,'missing_scan');
        if(mode==='run')ensure(j.done>=3&&j.at>=3&&j.approved===true,'sample_required');
        if(mode==='rollback')ensure(readerUuid(j.target)&&j.ids.includes(j.target),'rollback_target');
        if(mode==='sample'||mode==='run')await checkLayout(api,r.template,start,r);
        const limit=mode==='audit'?8:mode==='rollback'?1:2;
        for(let i=0;i<limit&&j.at<j.count&&Date.now()-start<19000;i++){
          const id=mode==='rollback'?j.target:j.ids[j.at];
          ensure(readerUuid(id)&&id!==r.pilot,'invalid_target');
          const outcome=await processPage(env,id,api,j);
          if(mode!=='audit'||outcome==='verified')j[outcome]=(j[outcome]||0)+1;
          j.at++;j.tries=0;j.error=null;
          if(mode==='sample'&&j.done===3){j.mode='check';break;}
          if(mode==='rollback'){j.mode='reverted';break;}
          if(mode==='run'&&(j.at-3)%10===0)break;
        }
        if(j.at>=j.count&&j.mode===mode)j.mode=mode==='audit'?'verified':'finished';
      }
    }catch(e){
      j.error=/^[a-z0-9_]{1,60}$/.test(e.message)?e.message:'job_interrupted';
      j.tries=(j.tries||0)+1;
      if(j.tries>=4||!/^(notion_429|notion_5\d\d|template_pending|job_interrupted)$/.test(j.error)){
        j.resume=mode;j.mode='hold';
      }
    }
    if(active.includes(j.mode))delay=j.error==='template_pending'?4:j.error?15:1;
    j.updated=Date.now();j.next=j.updated+(delay||0)*1000;
    const saved=await db.prepare("UPDATE reader_management SET value=? WHERE key=? AND json_extract(value,'$.mode')=?").bind(JSON.stringify(j),key,mode).run();
    if(!saved.meta.changes)delay=null;
  }finally{await db.prepare("DELETE FROM reader_sync_lock WHERE id='retro' AND owner=?").bind(owner).run();}
  if(delay!==null)await enqueue(env,delay);
}
