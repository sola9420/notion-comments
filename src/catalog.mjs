import {notion,ManagementError} from './management.mjs';
import {readerBook,readerTestParent,readerUuid,registeredBook} from './reader-core.mjs';
import {authHash} from './auth-core.mjs';

const catalogTitle='文章留言開關｜隔離測試';
const catalogOrigin='https://probe.example.invalid';
const layoutUrl=catalogOrigin+'/reader/layout-preview';
const layoutName='留言框高度範本｜隔離測試';
const layoutTarget='隔離樣本｜保留內文與高度';
const layoutText='這段原有心得應該保留在留言框上方。';
const catalogText=s=>[{type:'text',text:{content:s}}];
const catalogFields=['title','開放留言','留言區狀態'].map(k=>'filter_properties='+encodeURIComponent(k)).join('&');
const catalogError=(code,status=503)=>{throw new ManagementError(code,status);};
export {catalogChildren,catalogFields,catalogMatch,catalogName,catalogSet,validCatalogPage};
const catalogSave=(db,key,data)=>db.prepare('INSERT OR REPLACE INTO reader_management VALUES(?,?)').bind(key,JSON.stringify(data)).run();
async function catalogGet(db,key){
  const row=await db.prepare('SELECT value FROM reader_management WHERE key=?').bind(key).first();
  return row?JSON.parse(row.value):null;
}
async function catalogLease(db,work){
  const nonce=crypto.randomUUID(),start=Date.now();
  const lease=await db.prepare("INSERT INTO reader_sync_lock VALUES('catalog',?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires=excluded.expires WHERE reader_sync_lock.expires<? RETURNING owner").bind(nonce,start+90000,start).first();
  if(lease?.owner!==nonce)catalogError('catalog_busy',423);
  try{return await work(start);}
  finally{await db.prepare("DELETE FROM reader_sync_lock WHERE id='catalog' AND owner=?").bind(nonce).run();}
}
function validCatalogPage(p,cfg,id){
  return p?.object==='page'&&readerBook(p.id)===id&&id&&p.parent?.data_source_id===cfg.source&&p.in_trash===false&&!p.archived;
}
function catalogName(page){
  return Object.values(page.properties||{}).find(v=>Array.isArray(v.title))?.title.map(t=>t.plain_text??t.text?.content??'').join('').slice(0,200)||'未命名文章';
}
async function catalogChildren(api,id,start){
  const blocks=[];let cursor='';
  do{
    if(Date.now()-start>25000)catalogError('catalog_timeout');
    const list=await api('blocks/'+id+'/children?page_size=100'+(cursor?'&start_cursor='+encodeURIComponent(cursor):''));
    if(!Array.isArray(list.results)||typeof list.has_more!=='boolean'||(list.has_more&&(!list.next_cursor||cursor===list.next_cursor)))catalogError('incomplete_blocks');
    blocks.push(...list.results);cursor=list.has_more?list.next_cursor:'';
  }while(cursor);
  return blocks;
}
export async function catalogSetup(env,origin,api=notion.bind(null,env)){
  if(origin!==catalogOrigin)catalogError('isolated_origin_required',403);
  const db=env.P2_DB;
  return catalogLease(db,async start=>{
    const existing=await catalogGet(db,'catalog');
    if(existing)return existing;
    const parent=await api('pages/'+readerTestParent);
    if(parent.public_url!==null||parent.in_trash!==false||readerBook(parent.id)!==readerTestParent)catalogError('private_parent_required',403);
    const matches=(await catalogChildren(api,readerTestParent,start)).filter(b=>b.type==='child_database'&&b.child_database.title===catalogTitle);
    if(matches.length>1)catalogError('ambiguous_database');
    const database=matches.length?await api('databases/'+matches[0].id):await api('databases','POST',{
      parent:{type:'page_id',page_id:readerTestParent},is_inline:false,title:catalogText(catalogTitle),
      initial_data_source:{properties:{書名:{title:{}},開放留言:{checkbox:{}},留言區狀態:{select:{options:[
        {name:'待建立',color:'yellow'},{name:'已建立',color:'green'},{name:'建立失敗',color:'red'},{name:'已停用',color:'gray'}
      ]}}}}
    });
    if(database.parent?.page_id!==readerTestParent||database.public_url||database.data_sources?.length!==1)catalogError('invalid_catalog');
    const cfg={database:database.id,source:database.data_sources[0].id};
    const schema=await api('data_sources/'+cfg.source);
    if(schema.parent?.database_id!==cfg.database||!schema.properties?.書名?.title||!schema.properties?.開放留言?.checkbox||!schema.properties?.留言區狀態?.select)catalogError('invalid_schema');
    const sample='隔離樣本｜自動留言框';
    const lookup=await api('data_sources/'+cfg.source+'/query','POST',{filter:{property:'書名',title:{equals:sample}},page_size:2});
    if(lookup.results.length>1)catalogError('ambiguous_sample');
    const page=lookup.results[0]||await api('pages','POST',{parent:{type:'data_source_id',data_source_id:cfg.source},properties:{書名:{title:catalogText(sample)},開放留言:{checkbox:false},留言區狀態:{select:{name:'已停用'}}}});
    if(!validCatalogPage(page,cfg,readerBook(page.id))||page.public_url)catalogError('invalid_sample');
    cfg.sample=page.id;
    await catalogSave(db,'catalog',cfg);
    return cfg;
  });
}
export async function catalogStatus(db){
  const config=await catalogGet(db,'catalog');
  if(!config)return null;
  return {...config,last:await catalogGet(db,'catalogLast'),ids:(await db.prepare("SELECT substr(key,6) id FROM reader_management WHERE key LIKE 'book:%'").all()).results.map(r=>r.id)};
}
function catalogMatch(block,origin=catalogOrigin){
  if(block.type!=='embed'||block.in_trash||block.archived)return null;
  let u;try{u=new URL(block.embed.url);}catch{return null;}
  if(u.pathname!=='/reader')return null;
  if(u.origin!==origin)return u.origin===catalogOrigin?'foreign':null;
  return readerBook(u.searchParams.get('book'))||'invalid';
}
export async function checkLayout(api,template,start,release){
  const page=await api('pages/'+template);
  if(page.parent?.page_id!==(release?.templateParent||readerTestParent)||page.in_trash!==false||page.archived||page.public_url!==null||page.icon||page.cover||catalogName(page)!==(release?'留言框高度範本':layoutName))catalogError('invalid_layout_page');
  const blocks=await catalogChildren(api,template,start);
  if(blocks.length!==1||blocks[0].type!=='embed'||blocks[0].embed?.url!==(release?.origin||catalogOrigin)+'/reader/layout-preview'||blocks[0].embed.caption?.length||blocks[0].has_children)catalogError('invalid_layout_content');
}
async function applyLayout(db,api,template,id,start,blocks,beforeWrite=async()=>{},release){
  const origin=release?.origin||catalogOrigin;
  const key='layout:'+id;
  const placeholders=list=>list.filter(b=>b.type==='embed'&&b.embed?.url===origin+'/reader/layout-preview');
  if(!placeholders(blocks).length){
    const last=await catalogGet(db,key);
    if(last?.requested)catalogError('layout_pending',409);
    await checkLayout(api,template,start,release);
    await beforeWrite();
    // Notion merges asynchronously. A lost response must never trigger a second merge.
    await catalogSave(db,key,{requested:Date.now(),template});
    await api('pages/'+id,'PATCH',{template:{type:'template_id',template_id:template}});
    for(let i=0;i<4&&Date.now()-start<24000;i++){
      blocks=await catalogChildren(api,id,start);
      if(placeholders(blocks).length)break;
    }
  }
  const found=placeholders(blocks);
  if(!found.length)catalogError('layout_pending',409);
  if(found.length!==1||blocks.some(b=>catalogMatch(b,origin))||!readerBook(found[0].id))catalogError('conflicting_embed');
  await beforeWrite();
  const url=origin+'/reader?book='+id;
  const updated=await api('blocks/'+found[0].id,'PATCH',{embed:{url}});
  if(catalogMatch(updated,origin)!==id)catalogError('layout_unconfirmed');
  await catalogSave(db,key,{completed:Date.now(),template});
}
export async function catalogLayout(env,origin,mode,api=notion.bind(null,env)){
  if(origin!==catalogOrigin)catalogError('isolated_origin_required',403);
  const db=env.P2_DB;
  return catalogLease(db,async start=>{
    const cfg=await catalogGet(db,'catalog');
    if(!cfg)catalogError('missing_catalog',409);
    const parent=await api('pages/'+readerTestParent),database=await api('databases/'+cfg.database);
    if(parent.public_url!==null||parent.in_trash!==false||database.public_url!==null||database.parent?.page_id!==readerTestParent||!database.data_sources?.some(s=>s.id===cfg.source))catalogError('private_parent_required',403);
    if(mode==='prepareLayout'&&!cfg.layout){
      const matches=(await catalogChildren(api,readerTestParent,start)).filter(b=>b.type==='child_page'&&b.child_page.title===layoutName);
      if(matches.length>1)catalogError('ambiguous_layout');
      const template=matches[0]?.id||(await api('pages','POST',{parent:{type:'page_id',page_id:readerTestParent},properties:{title:{title:catalogText(layoutName)}},children:[{object:'block',type:'embed',embed:{url:layoutUrl}}]})).id;
      await checkLayout(api,template,start);
      const lookup=await api('data_sources/'+cfg.source+'/query','POST',{filter:{property:'書名',title:{equals:layoutTarget}},page_size:2});
      if(lookup.results.length>1)catalogError('ambiguous_sample');
      const target=lookup.results[0]||await api('pages','POST',{parent:{type:'data_source_id',data_source_id:cfg.source},properties:{書名:{title:catalogText(layoutTarget)},開放留言:{checkbox:false},留言區狀態:{select:{name:'已停用'}}},children:[{object:'block',type:'paragraph',paragraph:{rich_text:catalogText(layoutText)}}]});
      if(!validCatalogPage(target,cfg,target.id)||target.public_url!==null||target.id===cfg.sample)catalogError('invalid_sample');
      cfg.layout={template,target:target.id};
      await catalogSave(db,'catalog',cfg);
    }
    if(!cfg.layout)catalogError('missing_layout');
    const {template,target}=cfg.layout;
    if(mode==='testLayout'){
      const verify=async()=>{
        const page=await api('pages/'+target);
        if(!validCatalogPage(page,cfg,target)||page.public_url!==null||catalogName(page)!==layoutTarget||page.properties?.開放留言?.checkbox!==false||page.properties?.留言區狀態?.select?.name!=='已停用')catalogError('sample_properties_changed');
        const list=await catalogChildren(api,target,start);
        if(list[0]?.paragraph?.rich_text?.[0]?.plain_text!==layoutText||list.length>2)catalogError('sample_content_changed');
        return list;
      };
      const list=await verify();
      if(list.length===2&&list[1].embed?.url!==layoutUrl&&catalogMatch(list[1])!==target)catalogError('unexpected_block');
      if(catalogMatch(list.at(-1))!==target)await applyLayout(db,api,template,target,start,list);
      if(catalogMatch((await verify()).at(-1))!==target)catalogError('layout_unconfirmed');
      cfg.layout.checked=true;
      await catalogSave(db,'catalog',cfg);
    }
    return cfg.layout;
  });
}
async function catalogSet(db,id,name,enabled,enrollment){
  // A single transaction updates the switch and its audit trail, never the comments.
  const value=Number(enabled),now=Date.now();
  const hash=await authHash(JSON.stringify({field:'enabled',target:id,value:enabled}));
  await db.batch([
    db.prepare("INSERT INTO reader_ops(id,field,target,value,digest,actor,source,created_at) SELECT ?,'enabled',?,?,?,?, 'notion',? WHERE EXISTS (SELECT 1 FROM reader_books WHERE book_id=? AND enabled<>?) OR (?=1 AND NOT EXISTS(SELECT 1 FROM reader_books WHERE book_id=?))").bind(crypto.randomUUID(),id,value,hash,'notion-catalog',now,id,value,value,id),
    db.prepare('INSERT INTO reader_books(book_id,title,enabled) VALUES(?,?,?) ON CONFLICT(book_id) DO UPDATE SET title=excluded.title,enabled=excluded.enabled WHERE title<>excluded.title OR enabled<>excluded.enabled').bind(id,name,value),
    db.prepare("INSERT OR IGNORE INTO reader_management VALUES(?,'true')").bind('book:'+id),
    ...(enrollment?[db.prepare('INSERT OR REPLACE INTO reader_management VALUES(?,?)').bind('enrolled:'+id,JSON.stringify(enrollment))]:[])
  ]);
}
async function catalogOne(db,cfg,api,item,start,stats,release,from=null){
  const origin=release?.origin||catalogOrigin;
  const id=readerBook(item.id);
  if(!id||item.parent?.data_source_id!==cfg.source)catalogError('foreign_page');
  let page=item;
  const full=()=>api('pages/'+id);
  const eligible=()=>!from||newPage(page,cfg,id,release,from);
  const check=()=>{if(!validCatalogPage(page,cfg,id)||typeof page.properties?.開放留言?.checkbox!=='boolean'||!page.properties?.留言區狀態)catalogError('incomplete_page');};
  if(!validCatalogPage(page,cfg,id)||typeof page.properties?.開放留言?.checkbox!=='boolean'||!page.properties?.留言區狀態||!Object.values(page.properties).some(x=>Array.isArray(x.title)))page=await full();
  check();
  if(!eligible())return;
  const status=async name=>{
    if(!eligible())return;
    if(page.properties.留言區狀態.select?.name===name)return;
    await api('pages/'+id,'PATCH',{properties:{留言區狀態:{select:{name}}}});
    page.properties.留言區狀態.select={name};
  };
  const close=async()=>{
    if(!eligible())return;
    await catalogSet(db,id,catalogName(page),false);
    await status('已停用');stats.closed++;
  };
  if(!page.properties.開放留言.checkbox)return close();
  try{
    if(!page.properties.留言區狀態.select||page.properties.留言區狀態.select.name==='已停用')await status('待建立');
    const blocks=await catalogChildren(api,id,start);
    if(release&&blocks.some(b=>b.type==='embed'&&b.embed?.url===layoutUrl))catalogError('conflicting_embed');
    const embeds=blocks.map(b=>catalogMatch(b,origin)).filter(Boolean);
    const placeholders=blocks.filter(b=>b.type==='embed'&&b.embed?.url===origin+'/reader/layout-preview');
    if(embeds.length+placeholders.length>1||embeds.some(v=>v!==id)||(placeholders.length&&!cfg.layout?.checked))catalogError('conflicting_embed');
    if(embeds.length&&cfg.layout?.checked&&(await catalogGet(db,'layout:'+id))?.requested){
      await catalogSave(db,'layout:'+id,{completed:Date.now(),template:cfg.layout.template});
    }
    if(!embeds.length){
      page=await full();check();
      if(!page.properties.開放留言.checkbox)return close();
      if(Date.now()-start>25000)catalogError('catalog_timeout');
      if(cfg.layout?.checked){
        await applyLayout(db,api,cfg.layout.template,id,start,blocks,async()=>{
          page=await full();check();
          if(!eligible())catalogError('page_changed');
          if(!page.properties.開放留言.checkbox)catalogError('layout_cancelled');
          if(Date.now()-start>30000)catalogError('catalog_timeout');
        },release);
      }else{
        const url=catalogOrigin+'/reader?book='+id;
        const added=await api('blocks/'+id+'/children','PATCH',{children:[{object:'block',type:'embed',embed:{url}}]});
        if(!added.results?.some(b=>catalogMatch(b)===id))catalogError('append_unconfirmed');
      }
      stats.added++;
      page=await full();check();
      if(!page.properties.開放留言.checkbox)return close();
    }
    if(from){
      if(embeds.length){page=await full();check();}
      if(!eligible())return;
      if(!page.properties.開放留言.checkbox)return close();
    }
    await catalogSet(db,id,catalogName(page),true,from?[cfg.source,from]:null);
    await status('已建立');stats.ready++;
  }catch(e){
    if(e.message==='layout_cancelled')return close();
    if(e.message==='layout_pending'&&Date.now()-(await catalogGet(db,'layout:'+id))?.requested<120000)return;
    if(validCatalogPage(page,cfg,id)&&e.message!=='notion_429'&&Date.now()-start<30000)await status('建立失敗').catch(()=>{});
    throw e;
  }
}
function newPage(page,cfg,id,release,from){
  if(!readerUuid(id)||id===release.pilot||!validCatalogPage(page,cfg,id)||
    page.parent.database_id!==cfg.database||!(Date.parse(page.created_time)>=Date.parse(from))||
    typeof page.public_url!=='string')return false;
  const url=URL.parse(page.public_url);
  return url?.origin===release.publicOrigin&&!url.username&&!url.password;
}

// Scan new reviews first. Rotate past drafts and already provisioned books
// without applying a template to the entire database or changing any checkbox.
async function newBooks(env,cfg,api,start,stats,record){
  const {P2_DB:db,release:r,newBooksFrom:from}=env;
  const cursorKey='newBooksCursor:'+from;
  const cursor=await catalogGet(db,cursorKey);
  const filter={timestamp:'created_time',created_time:{on_or_after:from}};
  let batch;
  try{
    batch=await api('data_sources/'+cfg.source+'/query?'+catalogFields,'POST',{
      filter,sorts:[{timestamp:'created_time',direction:'descending'}],
      page_size:50,result_type:'page',...(cursor?{start_cursor:cursor}:{})
    });
  }catch(e){
    if(cursor&&e.message==='notion_400')await catalogSave(db,cursorKey,null);
    throw e;
  }
  if(!Array.isArray(batch.results)||typeof batch.has_more!=='boolean'||
    (batch.has_more&&(!batch.next_cursor||cursor===batch.next_cursor)))catalogError('incomplete_catalog');
  const known=new Map((await db.prepare('SELECT book_id,title,enabled FROM reader_books').all()).results.map(b=>[b.book_id,b]));
  // Rotate the starting point so a pair of broken embeds cannot starve the rest.
  const turnKey='newBooksTurn:'+from+':'+(cursor||'first');
  const turn=await catalogGet(db,turnKey);
  const after=batch.results.findIndex(item=>item.id===turn)+1;
  const rotated=batch.results.slice(after).concat(batch.results.slice(0,after));
  let processed=0,lastId=null;
  for(const item of rotated){
    const id=readerBook(item.id);
    if(!newPage(item,cfg,id,r,from))continue;
    const current=known.get(id),checked=item.properties?.開放留言?.checkbox;
    const status=item.properties?.留言區狀態?.select?.name;
    if(!current&&checked===false)continue;
    if(current&&Boolean(current.enabled)===checked&&current.title===catalogName(item)&&
      status===(checked?'已建立':'已停用'))continue;
    if(processed>=2||Date.now()-start>16000)break;
    processed++;
    lastId=item.id;
    try{
      const page=await api('pages/'+id);
      if(!newPage(page,cfg,id,r,from))continue;
      if(!page.properties?.開放留言?.checkbox&&!await registeredBook(env,id))continue;
      await catalogOne(db,cfg,api,page,start,stats,r,from);
    }catch(e){
      record(e,id);
      if(e.message==='notion_429')return;
    }
  }
  if(lastId&&lastId!==turn)await catalogSave(db,turnKey,lastId);
  if(batch.has_more||cursor)await catalogSave(db,cursorKey,batch.has_more?batch.next_cursor:null);
}

// Only previously verified imports can enter the old-book switch sync.
// Never attach another block, restore an opt-out or re-enrol a reverted page.
async function oldSwitches(env,cfg,api,start,stats,record){
  const db=env.P2_DB,r=env.release,from=env.newBooksFrom;
  const imported=await db.prepare(`SELECT b.book_id,b.title,b.enabled FROM reader_books b
    JOIN reader_management m ON m.key='retroPage:'||b.book_id
    JOIN reader_management e ON e.key='enrolled:'||b.book_id
    WHERE e.value=? AND json_extract(m.value,'$.state')='done'`).bind(JSON.stringify([r.source,from])).all();
  if(!imported.results.length)return;
  const known=new Map(imported.results.map(b=>[b.book_id,b]));
  const cursorKey='oldSwitchCursor:'+from;
  let cursor=await catalogGet(db,cursorKey),changed=0;
  for(let part=0;part<3&&Date.now()-start<18500;part++){
    let batch;
    try{
      batch=await api('data_sources/'+cfg.source+'/query?'+catalogFields,'POST',{
        filter:{timestamp:'created_time',created_time:{before:from}},
        sorts:[{timestamp:'created_time',direction:'ascending'}],page_size:100,result_type:'page',...(cursor?{start_cursor:cursor}:{})
      });
    }catch(e){
      if(cursor&&e.message==='notion_400')await catalogSave(db,cursorKey,null);
      throw e;
    }
    if(!Array.isArray(batch.results)||typeof batch.has_more!=='boolean'||
      (batch.has_more&&(!batch.next_cursor||cursor===batch.next_cursor)))catalogError('incomplete_catalog');
    for(const p of batch.results){
      const id=readerBook(p.id),b=known.get(id);
      if(!b||id===r.pilot)continue;
      const enabled=p.properties?.開放留言?.checkbox;
      if(typeof enabled==='boolean'&&enabled===!!b.enabled&&b.title===catalogName(p)&&
        p.properties?.留言區狀態?.select?.name===(enabled?'已建立':'已停用'))continue;
      if(changed>=2||Date.now()-start>20000)break;
      changed++;
      try{
        const page=await api('pages/'+id);
        if(!validCatalogPage(page,cfg,id)||page.parent.database_id!==cfg.database||
          !(Date.parse(page.created_time)<Date.parse(from))||typeof page.public_url!=='string'||
          URL.parse(page.public_url)?.origin!==r.publicOrigin)continue;
        const on=page.properties?.開放留言?.checkbox;
        if(typeof on!=='boolean'||page.properties.留言區狀態?.type!=='select')catalogError('incomplete_page');
        const name=on?'已建立':'已停用';
        await catalogSet(db,id,catalogName(page),on);
        if(page.properties.留言區狀態.select?.name!==name)
          await api('pages/'+id,'PATCH',{properties:{留言區狀態:{select:{name}}}});
        if(on)stats.ready++;else stats.closed++;
      }catch(e){
        record(e,id);if(e.message==='notion_429')return;
      }
    }
    cursor=batch.has_more?batch.next_cursor:null;
    if(!cursor||changed>=2)break;
  }
  if(cursor||await catalogGet(db,cursorKey))await catalogSave(db,cursorKey,cursor);
}

export async function catalogTick(env,api=notion.bind(null,env)){
  const db=env.P2_DB;
  return catalogLease(db,async start=>{
    const cfg=await catalogGet(db,'catalog');
    if(!cfg)catalogError('missing_catalog',409);
    const r=env.release;
    if(r&&(cfg.source!==r.source||cfg.database!==r.database||!cfg.layout?.checked||cfg.layout.template!==r.template))catalogError('catalog_scope_mismatch',403);
    const stats={start,ready:0,added:0,closed:0,errors:[]};
    const record=(e,id)=>stats.errors.push({id,error:e instanceof ManagementError?e.message:'catalog_unavailable'});
    try{
      if(r){
        const discover=env.newBooksFrom&&Date.parse(env.newBooksFrom)<=start;
        try{
          const page=await api('pages/'+r.pilot);
          if(!validCatalogPage(page,cfg,r.pilot)||URL.parse(page.public_url)?.origin!==r.publicOrigin)catalogError('foreign_page',403);
          await catalogOne(db,cfg,api,page,start,stats,r);
        }catch(e){
          if(!discover||e.message==='notion_429')throw e;
          record(e,r.pilot);
        }
        if(discover){
          await newBooks(env,cfg,api,start,stats,record);
          if(!stats.errors.length)await oldSwitches(env,cfg,api,start,stats,record);
        }
      }else{
      const cursor=await catalogGet(db,'catalogCursor');
      const batch=await api('data_sources/'+cfg.source+'/query?'+catalogFields,'POST',{page_size:6,result_type:'page',...(cursor?{start_cursor:cursor}:{})});
      if(!Array.isArray(batch.results)||typeof batch.has_more!=='boolean'||(batch.has_more&&!batch.next_cursor))catalogError('incomplete_catalog');
      for(const row of batch.results){
        if(Date.now()-start>22000){record(new ManagementError('catalog_timeout'));break;}
        try{await catalogOne(db,cfg,api,row,start,stats,r);}
        catch(e){record(e,readerBook(row.id));if(e.message==='notion_429')break;}
      }
      if(batch.has_more||cursor)await catalogSave(db,'catalogCursor',batch.has_more?batch.next_cursor:null);
      }
    }catch(e){
      record(e);
      if(e.message==='notion_400')await catalogSave(db,'catalogCursor',null);
    }
    stats.finished=Date.now();await catalogSave(db,'catalogLast',stats);
    return stats;
  });
}
