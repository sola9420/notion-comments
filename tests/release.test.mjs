import {beforeEach,afterEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {D1} from './local-db.mjs';
import {ownerAuthConfig} from '../src/owner-auth.mjs';
import {authRandom,authHash} from '../src/auth-core.mjs';
import {readerTestSitekey,readerTestSecret} from '../src/reader-core.mjs';
import {managementSync,notion} from '../src/management.mjs';
import {catalogTick} from '../src/catalog.mjs';
import {retro} from '../src/backfill.mjs';
import {homeId} from '../src/home-board.mjs';
import {writeArchive,readArchive} from '../src/recovery.mjs';
import worker from '../src/worker.mjs';
import {inspectConfig,bindings} from '../src/release.mjs';
import {prepareEmpty} from '../src/prepare.mjs';

const real=globalThis.fetch,uuid=()=>crypto.randomUUID(),base='https://comments.example.test';
let raw,db,id,page,widget,hook,owner,identity;
const call=(path,body,headers={},env=raw)=>worker.fetch(new Request(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',Origin:base,'X-Reader-Identity':identity,...headers},body:body&&JSON.stringify(body)}),env);
const admin=(action,data)=>call('/reader/admin/'+action,data,{Cookie:owner});
const draft=()=>({book:id,postId:uuid(),content:'保留原文',nickname:'',spoiler:false,token:'mock-comment-token'});
const post=(body=draft())=>call('/reader/api/post',body);
const list=()=>call('/reader/api/list?book='+id);
const count=()=>db.prepare('SELECT count(*) AS n FROM reader_comments').get().n;
beforeEach(async()=>{
  identity=authRandom();id=uuid();hook=()=>{};
  raw={PUBLIC_ORIGIN:base,RELEASE_MODE:'pro',ACCESS_AUD:'a'.repeat(64),NOTION_TOKEN:authRandom(),TURNSTILE_SECRET:authRandom(),TURNSTILE_SITEKEY:authRandom(),
    READER_FROM:'comments@alerts.example.invalid',READER_TO:ownerAuthConfig.allowedEmail,READER_POLL:{send(){}},READER_MAIL:{send(){}},
    BOOK_DATABASE:uuid(),BOOK_SOURCE:uuid(),ADMIN_DATABASE:uuid(),ADMIN_SOURCE:uuid(),ADMIN_PARENT:uuid(),PILOT_BOOK:id,LAYOUT_PARENT:uuid(),LAYOUT_PAGE:uuid(),
    COMMENTS_DB:new D1(),READER_BACKUP:new D1()};
  await prepareEmpty(raw);
  db=raw.COMMENTS_DB.db;
  assert.equal(db.prepare('SELECT paused FROM reader_settings').get().paused,1);
  db.prepare('UPDATE reader_settings SET paused=0').run();
  db.prepare('INSERT INTO reader_books VALUES(?,?,1)').run(id,'樣本');
  const token=authRandom();owner='__Host-guestbook_owner='+token;
  db.prepare('INSERT INTO owner_sessions VALUES(?,?,?,?,?)').run(await authHash(token),ownerAuthConfig.allowedEmail,'local',Date.now(),Date.now()+600000);
  widget={success:true,hostname:'comments.example.test',action:'comment'};
  page={object:'page',id,parent:{data_source_id:raw.BOOK_SOURCE},in_trash:false,public_url:'https://sample.notion.site/book',properties:{開放留言:{checkbox:true}}};
  globalThis.fetch=async(url,options)=>{
    if(String(url)==='https://challenges.cloudflare.com/turnstile/v0/siteverify'){
      assert.equal(options.body.get('secret'),raw.TURNSTILE_SECRET);hook();return Response.json(widget);
    }
    assert.equal(String(url),'https://api.notion.com/v1/pages/'+id);
    assert.equal(options.cache,'no-store');return Response.json(page);
  };
});
afterEach(()=>{globalThis.fetch=real;raw.COMMENTS_DB.db.close();raw.READER_BACKUP.db.close();});
function homeFixture(){
  const prior=globalThis.fetch;
  const home={object:'page',id:homeId,in_trash:false,parent:{type:'workspace',workspace:true},public_url:'https://sample.notion.site/'};
  db.prepare('INSERT INTO reader_books VALUES(?,?,1)').run(homeId,'首頁留言板');
  raw.HOME_NOTION_TOKEN=authRandom();
  let reads=0;
  globalThis.fetch=async(url,init)=>{
    if(String(url)!=='https://api.notion.com/v1/pages/'+homeId)return prior(url,init);
    assert.equal(init.headers.Authorization,'Bearer '+raw.HOME_NOTION_TOKEN);
    assert.equal(init.cache,'no-store');reads++;
    return Response.json(home);
  };
  return {home,reads:()=>reads,read:()=>call('/reader/api/list?book='+homeId)};
}
test('home and novels hide removed posts and keep a parent only while a public reply remains',async()=>{
  const home=homeFixture();
  for(const book of [id,homeId]){
    const data={...draft(),book};
    identity=authRandom();
    assert.equal((await post(data)).status,201);
    const change=async(value,target=data.postId)=>{
      assert.equal((await admin('action',{operationId:uuid(),field:'deleted',target,value})).status,200);
    };
    const read=async()=> (await (book===homeId?home.read():list())).json();
    await change(true);
    assert.deepEqual((await read()).items,[]);
    await change(false);
    assert.equal((await read()).items[0].content,data.content);
    const replies=[];
    for(let i=0;i<5;i++){
      identity=authRandom();
      const reply={...draft(),book,replyToId:data.postId,content:'回覆'+i};
      assert.equal((await post(reply)).status,201);
      replies.push(reply.postId);
    }
    await change(true);
    await change(true,replies[1]);
    const [thread]=(await read()).items;
    assert.equal(thread.content,'此留言已由管理員移除');
    assert.equal(thread.replyCount,4);
    assert.deepEqual(thread.replies.map(r=>r.content),['回覆0','回覆2','回覆3']);
    const more=async()=> (await call('/reader/api/replies?book='+book+'&root='+data.postId+'&cursor='+thread.replyCursor)).json();
    assert.deepEqual((await more()).items.map(r=>r.content),['回覆4']);
    for(const i of [0,2,3,4])await change(true,replies[i]);
    assert.deepEqual((await more()).items,[]);
    assert.deepEqual((await read()).items,[]);
    await change(false,replies[1]);
    assert.deepEqual((await read()).items[0].replies.map(r=>r.id),[replies[1]]);
    await change(false);
    assert.equal((await read()).items[0].content,data.content);
  }
});
test('homepage stays separate from novels, requires its own connection and checks every read',async()=>{
  assert.equal((await call('/home')).status,404);
  const f=homeFixture(),html=await (await call('/home?book='+id)).text();
  assert.match(html,/來聊聊吧！/);assert.ok(!html.includes(raw.HOME_NOTION_TOKEN));
  assert.match(html,/#stream \.thread>\.comment\{background:var\(--wash\)/);
  assert.match(html,/#stream \.replies,#stream \.reply,#stream \.spoiler\{background:transparent\}/);
  assert.ok(html.includes('--wash:rgba(250,218,104,.19)'));
  assert.doesNotMatch(html,/\.thread:nth-child/);
  const novel=await (await call('/reader?book='+id)).text();
  for(const style of ['--bg:#fffefa','--accent:#80601d','--wash:rgba(250,218,104,.19)','--gold:#f3d677','#send{background:var(--gold)']){
    assert.ok(novel.includes(style)&&html.includes(style),style);
  }
  assert.match(novel,/\.thread>\.comment::before\{[^}]*background:var\(--wash\)/);
  assert.ok(novel.includes('.thread,.replies,.reply,.spoiler{background:transparent}'));
  assert.ok(!novel.includes('id="stream"')&&!novel.includes('.composer{'));
  assert.ok(novel.includes('id="form"')&&novel.indexOf('id="form"')<novel.indexOf('id="comments"'));
  assert.match(novel,/送出留言<\/button>[^<]*<button[^>]*>清除草稿<\/button><\/div><\/fieldset><\/form>\s*<p id="availability"/);
  assert.ok(novel.includes('#form:not([hidden]) + .availability{font-size:10px;text-align:center'));
  assert.ok(novel.includes('#storage-note>span{display:block;font-size:10px;text-align:center}'));
  assert.ok(novel.includes('<span>草稿會保存在此瀏覽器；投稿成功後自動清除。</span>'));
  assert.ok(html.indexOf('id="stream"')<html.indexOf('id="form"'));
  assert.match(html,/option value="spam"/);assert.doesNotMatch(html,/讀完這篇文章/);
  const data={...draft(),book:homeId};
  assert.equal((await post(data)).status,201);assert.equal(f.reads(),2);
  assert.equal((await (await list()).json()).items.length,0);
  assert.equal((await (await f.read()).json()).items[0].id,data.postId);
  assert.equal(f.reads(),3);assert.equal((await f.read()).status,200);assert.equal(f.reads(),4);
  const overview=await (await admin('list',{})).json();
  assert.equal(overview.comments[0].book_id,homeId);
  assert.equal(overview.books.find(b=>b.book_id===homeId).title,'首頁留言板');
  const toggle=target=>admin('action',{operationId:uuid(),field:'enabled',target,value:false,source:'admin'});
  assert.equal((await toggle(id)).status,404);assert.equal((await toggle(homeId)).status,200);
  const paused=await (await f.read()).json();
  assert.equal(paused.canPost,false);assert.equal(paused.items.length,1);
  assert.equal((await (await list()).json()).canPost,true);
  delete raw.HOME_NOTION_TOKEN;
  assert.equal((await f.read()).status,404);
});
test('homepage withdraws immediately on unpublished, mismatched, archived or unconfirmed page, including during verification',async()=>{
  const f=homeFixture(),snapshot=structuredClone(f.home);
  for(const patch of [{id:uuid()},{public_url:null},{public_url:'https://example.org/'},{archived:true},{in_trash:true},{parent:{database_id:raw.BOOK_DATABASE}},{parent:null}]){
    delete f.home.archived;
    Object.assign(f.home,snapshot,patch);assert.equal((await f.read()).status,503);
  }
  Object.assign(f.home,snapshot);
  hook=()=>{f.home.public_url=null;};
  assert.equal((await post({...draft(),book:homeId})).status,503);assert.equal(count(),0);
  globalThis.fetch=async()=>{throw Error('offline');};assert.equal((await f.read()).status,503);
});
test('an unrelated table resembling a platform prefix stops initialization before either database changes',async()=>{
  const main=new D1(),backup=new D1();
  try{
    backup.db.exec('CREATE TABLE acf_data(id INTEGER)');
    await assert.rejects(prepareEmpty({...raw,COMMENTS_DB:main,READER_BACKUP:backup}),/nonempty_database/);
    assert.equal(main.db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table'").get().n,0);
    assert.equal(backup.db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table'").get().n,1);
  }finally{main.db.close();backup.db.close();}
});
test('missing settings, dummy keys, test audience and swapped databases cannot activate',async()=>{
  for(const key of Object.keys(raw))assert.ok(inspectConfig({...raw,[key]:undefined}).includes(key),key);
  for(const bad of [{TURNSTILE_SECRET:readerTestSecret},{TURNSTILE_SITEKEY:readerTestSitekey},{ACCESS_AUD:ownerAuthConfig.audience},
    {PUBLIC_ORIGIN:'https://example.invalid'},{READER_TO:'other@example.invalid'},{TURNSTILE_SITEKEY:'</script>'},
    {COMMENTS_DB:raw.READER_BACKUP,READER_BACKUP:raw.COMMENTS_DB},{PILOT_BOOK:uuid()}]){
    assert.equal((await call('/reader/api/list?book='+id,null,{}, {...raw,...bad})).status,503);
  }
  await assert.rejects(prepareEmpty(raw),/nonempty_database/);
  assert.equal((await worker.fetch(new Request('https://other.example/reader'),raw)).status,404);
});
test('reader, login and admin HTML render with fresh nonces and no dummy key or secret',async()=>{
  for(const path of ['/reader','/reader/admin','/p2']){
    const response=await call(path),html=await response.text(),nonce=html.match(/<script nonce="([^"]+)">/)[1];
    assert.ok(response.headers.get('Content-Security-Policy').includes("'nonce-"+nonce+"'"));
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    assert.ok(!(await (await call(path)).text()).includes(nonce));
    for(const value of [raw.TURNSTILE_SECRET,readerTestSitekey,raw.NOTION_TOKEN,readerTestSecret])assert.ok(!html.includes(value));
    new Script(html.split('nonce="'+nonce+'">')[1].split('</script>')[0]);
    if(path==='/reader'){assert.ok(html.includes(raw.TURNSTILE_SITEKEY));assert.match(html,/action:\s*['"]report/);assert.match(html,/action:\s*['"]comment/);}
  }
});
test('owner login, standalone and Notion controls share the board palette and distinguish destructive actions',async()=>{
  const home=await (await call('/reader')).text();
  for(const path of ['/p2','/reader/admin','/reader/admin?surface=notion']){
    const html=await (await call(path)).text();
    for(const color of ['--bg:#fffefa','--accent:#80601d','--gold:#f3d677','--wash:rgba(250,218,104,.19)']){
      assert.ok(home.includes(color)&&html.includes(color));
    }
    assert.ok(!html.includes('#6d4c76'));
    assert.match(html,/class="brand"/);
  }
  const first=draft();await post(first);
  db.prepare('UPDATE reader_comments SET created_at=created_at-31000').run();
  await post({...draft(),replyToId:first.postId});
  const {els}=await adminScreen();
  const [reply,root]=els.list.children;
  assert.equal(root.className,'thread');
  assert.equal(reply.className,'thread reply');
  const detail=root.children[0].children;
  assert.equal(detail.find(e=>e.textContent==='刪除').className,'danger');
  assert.equal(detail.find(e=>e.tag==='details').children.at(-1).className,'primary');
});
test('only reader pages allow embedding on the public Notion site and custom domain',async()=>{
  for(const path of ['/reader','/reader/layout-preview','/reader/admin','/p2']){
    const response=await call(path);
    const parents=response.headers.get('Content-Security-Policy').match(/frame-ancestors ([^;]+)/)[1].split(' ');
    const publicPage=path==='/reader'||path==='/reader/layout-preview';
    assert.deepEqual(parents.sort(),['https://www.notion.so','https://www.notion.com','https://app.notion.com',
      ...(publicPage?['https://example.test','https://sample.notion.site']:[])].sort());
  }
});
test('unauthorized requests and test fixtures are not exposed, even with owner session',async()=>{
  for(const path of ['/','/p2/api/setup','/reader/admin/fault_once','/reader/admin/setup','/reader/admin/connect'])assert.equal((await call(path,{},{Cookie:owner})).status,404);
  assert.equal((await admin('catalog',{mode:'setup'})).status,404);
  assert.equal((await admin('archive',{mode:'test-mail'})).status,404);
  assert.equal((await call('/reader/admin/list',{})).status,401);
  assert.equal((await call('/reader/admin/list',{},{Cookie:owner,Origin:'https://example.invalid'})).status,403);
  assert.equal((await call('/reader/api/list?book='+uuid())).status,404);
});
test('Notion and Turnstile reject redirects without forwarding credentials',async()=>{
  const normal = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url,options) => {
    if (String(url).endsWith('/siteverify') || String(url).endsWith('/pages/probe')) {
      seen.push(options.redirect);
      return Response.redirect('https://invalid.example/',307);
    }
    return normal(url,options);
  };
  try {
    await assert.rejects(notion(raw,'pages/probe'),/notion_307/);
    assert.equal((await post()).status,403);
    assert.deepEqual(seen,['manual','manual']);
  } finally { globalThis.fetch=normal; }
});
test('Server validation requires success, expected action, correct hostname and non-test token',async()=>{
  for(const token of ['',123,'XXXX.DUMMY.TOKEN.XXXX','x'.repeat(2049)])assert.equal((await post({...draft(),token})).status,403);
  for(const patch of [{success:false},{hostname:'example.com'},{action:'report'},{action:null}]){
    const prior=widget;widget={...widget,...patch};assert.equal((await post()).status,403);widget=prior;
  }
  assert.equal(count(),0);assert.equal((await post()).status,201);assert.equal(count(),1);
  const data=await (await list()).json();assert.equal(data.testOnly,false);assert.equal(data.items.length,1);
});
test('unpublished, moved and ambiguous books fail closed, checkbox stops posts but preserves history',async()=>{
  assert.equal((await post()).status,201);page.properties.開放留言.checkbox=false;
  const data=await (await list()).json();assert.equal(data.canPost,false);assert.equal(data.items.length,1);
  assert.equal((await post()).status,403);
  for(const patch of [{public_url:null},{in_trash:true},{archived:true},{public_url:'https://other.notion.site/page'},{parent:{}},{properties:{}}]){
    const prior=page;page={...page,...patch};assert.equal((await list()).status,503);assert.equal((await post()).status,503);page=prior;
  }
});
test('unpublishing during verification cancels the pending post',async()=>{
  hook=()=>page.public_url=null;assert.equal((await post()).status,503);assert.equal(count(),0);
});
test('backup outage blocks permanent purge but leaves emergency moderation available',async()=>{
  const row=draft();await post(row);
  raw.READER_BACKUP.prepare=()=>{throw Error('offline');};
  assert.equal((await list()).status,200);
  assert.equal((await (await admin('archive',{mode:'status'})).json()).unavailable,true);
  const deletion=uuid();
  assert.equal((await admin('action',{field:'deleted',target:row.postId,value:true,operationId:deletion})).status,200);
  const result=await admin('action',{field:'purge',target:row.postId,value:'永久清除 '+row.postId.slice(0,8),operationId:uuid(),deletion});
  assert.equal(result.status,503);
  assert.equal(db.prepare('SELECT purged FROM reader_comments').get().purged,0);
});
test('reviewed reports persist, new reports reopen, stale actions do not swallow unseen reports',async()=>{
  const first=draft();await post(first);
  const report=()=>call('/reader/api/report',{id:uuid(),book:id,commentId:first.postId,reason:'spam',detail:'說明',token:'mock-report-token'},{'X-Reader-Identity':authRandom()});
  assert.equal((await report()).status,403);widget.action='report';
  const status=async()=>{const data=await (await admin('list',{})).json();return data.comments[0];};
  const mark=value=>admin('action',{field:'reviewed',target:first.postId,value,operationId:uuid()});
  await report();const seq=(await status()).latest_report;assert.equal(seq,1);
  assert.equal((await mark(seq+1)).status,409);assert.equal((await mark(seq)).status,200);
  assert.equal((await status()).reviewed,seq);await report();await mark(seq);
  const c=await status();assert.equal(c.report_count,2);assert.ok(c.latest_report>c.reviewed);
  await mark(c.latest_report);await mark(seq);assert.equal((await status()).reviewed,2);
  const archive=await writeArchive(bindings(raw));const restored=await readArchive(raw.READER_BACKUP,archive.day);
  assert.equal(restored.reports.length,2);assert.equal(restored.ops.filter(o=>o.field==='reviewed').length,4);
});
test('published administration database blocks mirroring before any write',async()=>{
  const methods=[];globalThis.fetch=async(url,o)=>{methods.push(o.method);return Response.json({public_url:'https://example.invalid'});};
  const run=await managementSync(bindings(raw));assert.equal(run.errors[0].error,'private_management_required');assert.deepEqual(methods,['GET']);
});
test('pilot cron handles only one page and updates the copied embed with the production origin',async()=>{
  const env=bindings(raw),seen=[],blocks=[];
  page.properties.書名={title:[{plain_text:'試行'}]};page.properties.留言區狀態={select:null};
  const fake=async(path,method='GET',body)=>{
    seen.push(path);
    if(path==='pages/'+id){
      if(body?.template){assert.equal(body.template.template_id,raw.LAYOUT_PAGE);blocks.push({...preview,id:uuid()});}
      if(body?.properties)Object.assign(page.properties,body.properties);
      return structuredClone(page);
    }
    if(path==='pages/'+raw.LAYOUT_PAGE)return {parent:{page_id:raw.LAYOUT_PARENT},in_trash:false,public_url:null,properties:{title:{title:[{plain_text:'留言框高度範本'}]}}};
    if(path.startsWith('blocks/'+raw.LAYOUT_PAGE+'/'))return {results:[preview],has_more:false};
    if(path.startsWith('blocks/'+id+'/'))return {results:structuredClone(blocks),has_more:false};
    if(path==='blocks/'+blocks[0]?.id)return blocks[0]={...blocks[0],...body};
    throw Error('unexpected');
  };
  const preview={type:'embed',embed:{url:base+'/reader/layout-preview'}};
  const stats=await catalogTick(env,fake);assert.equal(stats.ready,1);assert.equal(stats.added,1);
  assert.equal(blocks[0].embed.url,base+'/reader?book='+id);
  assert.equal((await catalogTick(env,fake)).added,0);assert.equal(blocks.length,1);
  assert.ok(seen.every(path=>!path.includes('query')));
});
function newBookFixture(){
  raw.NEW_BOOKS_FROM='2026-01-01T00:00:00.000Z';
  const env=bindings(raw),reads=[],writes=[],blocks=new Map(),books=new Map(),queries=[];
  const preview={type:'embed',embed:{url:base+'/reader/layout-preview'}};
  function make(book=uuid(),patch={}){
    const p={...structuredClone(page),id:book,created_time:raw.NEW_BOOKS_FROM,
      parent:{data_source_id:raw.BOOK_SOURCE,database_id:raw.BOOK_DATABASE},
      public_url:'https://sample.notion.site/'+book.replaceAll('-',''),...patch};
    p.properties.書名={title:[{plain_text:'新書'}]};p.properties.留言區狀態={select:null};
    books.set(book,p);blocks.set(book,[{type:'paragraph',paragraph:{rich_text:[]}}]);return p;
  }
  const pilot=make(id);pilot.properties.留言區狀態.select={name:'已建立'};
  blocks.get(id).push({type:'embed',embed:{url:base+'/reader?book='+id}});
  const api=async(path,method='GET',body)=>{
    if(path.startsWith('data_sources/'+raw.BOOK_SOURCE+'/query?')){
      queries.push(body);return {results:structuredClone([...books.values()]),has_more:false};
    }
    if(path==='pages/'+raw.LAYOUT_PAGE)return {parent:{page_id:raw.LAYOUT_PARENT},in_trash:false,public_url:null,properties:{title:{title:[{plain_text:'留言框高度範本'}]}}};
    if(path.startsWith('blocks/'+raw.LAYOUT_PAGE+'/'))return {results:[preview],has_more:false};
    const key=path.split('/')[1];
    if(path.startsWith('pages/')&&books.has(key)){
      reads.push(key);
      if(method==='PATCH'){
        writes.push(key);
        if(body.template)blocks.get(key).push({...structuredClone(preview),id:uuid()});
        else {assert.deepEqual(Object.keys(body.properties),['留言區狀態']);Object.assign(books.get(key).properties,body.properties);}
      }
      return structuredClone(books.get(key));
    }
    if(path.startsWith('blocks/')&&blocks.has(key))return {results:structuredClone(blocks.get(key)),has_more:false};
    for(const [book,items] of blocks){
      const found=items.find(b=>b.id===key);
      if(found&&method==='PATCH'){writes.push(book);return Object.assign(found,body);}
    }
    throw Error('unexpected path '+path);
  };
  return {make,env,api,blocks,reads,writes,queries,tick:()=>catalogTick(env,api)};
}
test('old article inventory respects opt-in and rechecks it before merging',async()=>{
  const f=retroFixture();
  f.books[0].properties.開放留言.checkbox=false;
  assert.equal((await f.step()).count,4);
  f.books[1].properties.開放留言.checkbox=false;
  await f.step({mode:'sample'});
  for(const p of f.books.slice(0,2))assert.equal(f.blocks.get(p.id).length,1);
});
function retroFixture(){
  const f=newBookFixture(),env=f.env;
  env.newBooksFrom='2026-12-21T02:53:00.000Z';
  const books=Array.from({length:6},()=>f.make());
  for(const p of books){
    p.properties.開放留言.checkbox=true;
    p.properties.留言區狀態.type='select';
    f.blocks.get(p.id)[0].id=uuid();
  }
  books[5].public_url=null;
  f.blocks.get(books[4].id).push({type:'embed',embed:{url:base+'/reader?book='+books[4].id}});
  const api=async(path,method,body)=>{
    if(body?.properties?.留言區狀態){
      const p=books.find(p=>path==='pages/'+p.id);
      assert.deepEqual(Object.keys(body.properties),method==='PATCH'&&body.properties.開放留言?['開放留言','留言區狀態']:['留言區狀態']);
      f.writes.push(p.id);
      if(body.properties.開放留言)p.properties.開放留言.checkbox=body.properties.開放留言.checkbox;
      p.properties.留言區狀態.select=body.properties.留言區狀態.select;
      return structuredClone(p);
    }
    if(method==='DELETE'){
      for(const blocks of f.blocks.values())if(path==='blocks/'+blocks.at(-1).id)return blocks.pop();
      throw Error('unexpected_remove');
    }
    return f.api(path,method,body);
  };
  const set=state=>db.prepare("INSERT OR REPLACE INTO reader_management VALUES('retro:v1',?)").run(JSON.stringify(state));
  const read=()=>JSON.parse(db.prepare("SELECT value FROM reader_management WHERE key='retro:v1'").get().value);
  set({mode:'scan'});
  const step=async(patch={},hook=api)=>{set({...read(),next:0,...patch});await retro(env,hook);return read();};
  return {...f,books,api,step};
}
test('old switches follow Notion only for imported pages, without adding another frame or touching drafts',async()=>{
  const f=retroFixture();await f.step();await f.step({mode:'sample'});
  db.prepare("UPDATE reader_management SET value=json_set(value,'$.source',?,'$.database',?) WHERE key='catalog'").run(f.env.release.source,f.env.release.database);
  const p=f.books[0],other=f.books[2],original=structuredClone(f.blocks.get(p.id));
  other.properties.開放留言.checkbox=true;
  f.writes.length=0;
  for(const on of [false,true]){
    p.properties.開放留言.checkbox=on;
    p.properties.留言區狀態.type='select';
    const result=await catalogTick(f.env,f.api);
    assert.deepEqual(result.errors,[]);
    assert.equal(p.properties.留言區狀態.select.name,on?'已建立':'已停用');
    assert.equal(db.prepare('SELECT enabled FROM reader_books WHERE book_id=?').get(p.id).enabled,Number(on));
    assert.deepEqual(f.blocks.get(p.id),original);
  }
  assert.deepEqual(f.writes,[p.id,p.id]);
  assert.equal(other.properties.留言區狀態.select,null);
  assert.equal(f.blocks.get(other.id).length,1);
  assert.equal(f.blocks.get(f.books[5].id).length,1);
});
test('backfill snapshots only old published pages, stops after three, audits and can undo a single owned embed',async()=>{
  const f=retroFixture(),scan=await f.step();
  assert.equal(scan.mode,'review');assert.equal(scan.count,5);assert.equal(scan.other,1);assert.equal(scan.existing,1);
  assert.equal(f.writes.length,0);
  assert.equal((await f.step({mode:'sample'})).done,2);
  const sample=await f.step();assert.equal(sample.mode,'check');assert.equal(sample.done,3);
  assert.equal((await f.step()).done,3);
  const result=await f.step({mode:'run',approved:true});assert.equal(result.mode,'finished');assert.equal(result.done,4);assert.equal(result.skipped,1);
  const audit=await f.step({mode:'audit',at:0});
  assert.equal(audit.verified,4);assert.equal(audit.skipped,1);
  const target=f.books[0].id;
  assert.equal((await f.step({mode:'rollback',at:0,target})).mode,'reverted');
  assert.equal(f.blocks.get(target).length,1);assert.equal(f.books[0].properties.開放留言.checkbox,true);
  assert.equal(f.books[1].properties.開放留言.checkbox,true);
  assert.equal(f.books[4].properties.開放留言.checkbox,true);
});
test('a slow template is checked again without resubmission',async()=>{
  const f=retroFixture();await f.step();
  let merges=0,waiting=0;
  const step=await f.step({mode:'sample'},async(...args)=>{
    const result=await f.api(...args);
    if(args[2]?.template){merges++;waiting=2;}
    if(waiting&&args[0].includes('/children?')){result.results.pop();waiting--;}
    return result;
  });
  assert.equal(step.done,2);assert.equal(merges,2);
  assert.equal(f.blocks.get(f.books[0].id).length,2);
});
test('a lost template response resumes once, unrelated changes stop the batch',async()=>{
  const f=retroFixture();await f.step();let once=true;
  const issue=await f.step({mode:'sample'},async(...args)=>{
    const result=await f.api(...args);
    if(once&&args[2]?.template){once=false;throw Error('notion_503');}
    return result;
  });
  assert.equal(issue.error,'notion_503');
  const retry=await f.step();assert.equal(retry.done,2);assert.equal(f.blocks.get(f.books[0].id).length,2);
  const bad=await f.step({},async(...args)=>{
    const result=await f.api(...args);
    if(args[2]?.template)f.blocks.get(f.books[2].id)[0].paragraph.rich_text.push({plain_text:'changed'});
    return result;
  });
  assert.equal(bad.mode,'hold');assert.equal(bad.error,'original_changed');
  assert.equal(f.books[2].properties.開放留言.checkbox,true);
});
test('automatic discovery is opt-in, skips old reviews, drafts, wrong sources and unchecked pages',async()=>{
  const f=newBookFixture();
  const old=f.make(uuid(),{created_time:'2025-12-31T23:59:59.000Z'});
  f.make(uuid(),{public_url:null});f.make(uuid(),{parent:{data_source_id:uuid()}});
  f.make(uuid(),{public_url:'https://example.invalid/review'});f.make(uuid(),{created_time:undefined});
  f.make().properties.開放留言.checkbox=false;
  for(const from of [undefined,'bad','2026-02-31T00:00:00.000Z','2099-01-01T00:00:00.000Z']){
    await catalogTick(bindings({...raw,NEW_BOOKS_FROM:from}),f.api);
  }
  assert.equal(f.queries.length,0);
  const result=await f.tick();assert.deepEqual(result.errors,[]);
  assert.equal(f.queries[0].filter.created_time.on_or_after,raw.NEW_BOOKS_FROM);
  assert.deepEqual([...new Set(f.reads)],[id]);assert.deepEqual(f.writes,[]);
  db.prepare('INSERT INTO reader_books VALUES(?,?,1)').run(old.id,'舊文');
  assert.equal((await call('/reader/api/list?book='+old.id)).status,404);
});
test('a published new review gets one unique board, isolated comments, opt-out and restore',async()=>{
  const f=newBookFixture(),p=f.make(),book=p.id;
  const getBook=()=>call('/reader/api/list?book='+book);
  assert.equal((await getBook()).status,404);
  const result=await f.tick();assert.deepEqual(result.errors,[]);assert.equal(result.added,1);
  assert.equal((await f.tick()).added,0);assert.deepEqual([...new Set(f.writes)],[book]);
  assert.equal(f.blocks.get(book).length,2);assert.equal(f.blocks.get(book)[0].type,'paragraph');
  assert.equal(f.blocks.get(book)[1].embed.url,base+'/reader?book='+book);
  assert.equal(p.properties.留言區狀態.select.name,'已建立');
  const prior=globalThis.fetch;
  globalThis.fetch=async(url,options)=>String(url).endsWith('/pages/'+book)?Response.json(p):prior(url,options);
  assert.equal((await post({...draft(),book})).status,201);
  assert.equal((await (await list()).json()).items.length,0);
  assert.equal((await (await getBook()).json()).items.length,1);
  p.properties.開放留言.checkbox=false;
  assert.equal((await post({...draft(),book})).status,403);
  await f.tick();assert.equal(p.properties.留言區狀態.select.name,'已停用');
  assert.equal((await (await getBook()).json()).items.length,1);
  p.properties.開放留言.checkbox=true;await f.tick();
  assert.equal((await (await getBook()).json()).canPost,true);assert.equal(f.blocks.get(book).length,2);
  p.public_url=null;assert.equal((await getBook()).status,503);
  assert.equal((await post({...draft(),book})).status,503);
  delete raw.NEW_BOOKS_FROM;assert.equal((await getBook()).status,404);
  assert.equal((await list()).status,200);
});
test('a copied pilot URL or a second embed cannot activate a different book or starve later books',async()=>{
  const f=newBookFixture(),a=f.make(),b=f.make(),c=f.make();
  f.blocks.get(a.id).push(f.blocks.get(id)[1]);
  const embed={type:'embed',embed:{url:base+'/reader?book='+b.id}};
  f.blocks.get(b.id).push(embed,embed);
  assert.equal((await f.tick()).errors.length,2);
  assert.equal((await f.tick()).added,1);
  assert.equal(c.properties.留言區狀態.select.name,'已建立');
  for(const p of [a,b])assert.equal((await call('/reader/api/list?book='+p.id)).status,404);
});
test('unavailable pilot does not block a new book and unpublishing during setup prevents the embed',async()=>{
  const f=newBookFixture(),p=f.make(),other=f.make();
  const api=async(path,method,body)=>{
    if(path==='pages/'+id)throw Error('notion_404');
    if(path.startsWith('blocks/'+p.id+'/children'))p.public_url=null;
    return f.api(path,method,body);
  };
  const stats=await catalogTick(f.env,api);
  assert.ok(stats.errors.some(e=>e.id===id));
  assert.equal(f.blocks.get(p.id).length,1);
  assert.equal((await call('/reader/api/list?book='+p.id)).status,404);
  assert.equal(other.properties.留言區狀態.select.name,'已建立');
});
for(const author of ['reader','owner'])test('newly enrolled book syncs '+author+' posts only into the private management source under its own ID',async()=>{
  const f=newBookFixture(),p=f.make(),book=p.id;
  await f.tick();
  let mirror;
  const prior=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
    const path=String(url).replace('https://api.notion.com/v1/','');
    if(path==='pages/'+book)return Response.json(p);
    if(path==='databases/'+raw.ADMIN_DATABASE)return Response.json({public_url:null,in_trash:false,parent:{page_id:raw.ADMIN_PARENT},data_sources:[{id:raw.ADMIN_SOURCE}]});
    if(path==='pages/'+raw.ADMIN_PARENT)return Response.json({id:raw.ADMIN_PARENT,in_trash:false,public_url:null});
    if(path.startsWith('data_sources/'+raw.ADMIN_SOURCE+'/query'))return Response.json({results:[]});
    if(path==='pages'&&options.method==='POST'){
      mirror={...JSON.parse(options.body),id:uuid(),public_url:null,in_trash:false};
      return Response.json(mirror);
    }
    if(path==='pages/'+mirror?.id&&options.method==='GET')return Response.json(mirror);
    if(path==='pages/'+mirror?.id&&options.method==='PATCH'){
      Object.assign(mirror.properties,JSON.parse(options.body).properties);return Response.json(mirror);
    }
    return prior(url,options);
  };
  const comment={...draft(),book};
  assert.equal((await (author==='owner'?call('/reader/api/post',{...comment,asOwner:true,token:null},{Cookie:owner}):post(comment))).status,201);
  const sync=()=>managementSync(f.env,'background',comment.postId);
  assert.deepEqual((await sync()).errors,[]);
  assert.equal(mirror.parent.data_source_id,raw.ADMIN_SOURCE);
  assert.equal(mirror.properties.文章ID.rich_text[0].text.content,book);
  assert.equal(mirror.properties.站主.checkbox,author==='owner');
  assert.equal(mirror.properties.未讀.checkbox,author!=='owner');
  mirror.properties.狀態.select.name='已刪除';
  assert.deepEqual((await sync()).errors,[]);
  assert.equal(db.prepare('SELECT deleted FROM reader_comments WHERE id=?').get(comment.postId).deleted,1);
  mirror.properties.狀態.select.name='顯示';
  assert.deepEqual((await sync()).errors,[]);
  assert.equal(db.prepare('SELECT deleted FROM reader_comments WHERE id=?').get(comment.postId).deleted,0);
});
// Exercise the actual inline client from the response, including after bundling.
async function adminScreen(search='',send=admin){
  const html=await (await call('/reader/admin'+search)).text();
  const node=tag=>({tag,children:[],textContent:'',append(...x){this.children.push(...x);},
    prepend(...x){this.children.unshift(...x);},replaceChildren(...x){this.children=x;},
    after(x){this.afterNode=x;},setAttribute(k,v){this[k]=v;}});
  const els=Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(m=>[m[1],node(m[1])]));
  const document={querySelector:s=>els[s.slice(1)],createElement:node};
  let firstResponse;
  const fetch=(path,o)=>firstResponse=send(path.split('/').at(-1),JSON.parse(o.body));
  new Script(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1]).runInNewContext({
    document,location:new URL(base+'/reader/admin'+search),crypto,fetch,URL,URLSearchParams
  });
  await firstResponse;
  await new Promise(resolve=>setImmediate(resolve));
  const textOf=el=>[el.textContent,...el.children.map(textOf)].join(' ');
  const find=(el,label)=>el.textContent===label?el:el.children.map(c=>find(c,label)).find(Boolean);
  return {els,textOf,click:label=>find(els.list,label).onclick()};
}
test('admin trash hides deleted records by default, scopes Notion links and restores the same comment',async()=>{
  const row=draft();
  assert.equal((await post(row)).status,201);
  const standalone=await adminScreen();
  await standalone.click('刪除');
  const {els,textOf}=standalone;
  assert.equal(els.list.children.length,0);
  assert.equal(els['trash-count'].textContent,'（1）');
  const overview=await (await admin('list',{})).json();
  assert.deepEqual(overview.comments,[]);
  assert.equal(overview.trashCount,1);
  assert.equal((await admin('list',{trash:'false'})).status,400);
  const unrelated=await (await admin('list',{focus:uuid(),trash:true})).json();
  assert.equal(unrelated.trashCount,0);
  assert.deepEqual(unrelated.comments,[]);
  const embed=await adminScreen('?surface=notion&comment='+row.postId);
  assert.doesNotMatch(textOf(embed.els.list),/保留原文/);
  await embed.els.trash.onclick();
  assert.match(textOf(embed.els.list),/保留原文/);
  assert.match(textOf(embed.els.list),/復原/);
  assert.doesNotMatch(textOf(embed.els.list),/以留言板主回覆/);
  await els.trash.onclick();
  assert.equal(els.trash['aria-pressed'],'true');
  await standalone.click('復原');
  assert.equal(els.list.children.length,0);
  assert.equal(els['trash-count'].textContent,'（0）');
  await els.inbox.onclick();
  assert.equal(els.list.children[0].id,'row-'+row.postId);
  assert.match(textOf(els.list),/保留原文/);
  assert.equal((await (await list()).json()).items[0].id,row.postId);
});
test('trash pagination excludes purged rows and returns to the previous page after its last restore',async()=>{
  const row=draft();
  assert.equal((await post(row)).status,201);
  const clone=db.prepare(`INSERT INTO reader_comments(id,book_id,nickname,content,author_hash,ip_hash,display_id,created_at,digest,deleted,purged)
    SELECT ?,book_id,nickname,content,author_hash,ip_hash,display_id,created_at,digest,1,? FROM reader_comments WHERE id=?`);
  const earliest=uuid();
  clone.run(earliest,0,row.postId);
  for(let i=0;i<100;i++)clone.run(uuid(),0,row.postId);
  clone.run(uuid(),1,row.postId);
  const s=await adminScreen();
  assert.equal(s.els.list.children.length,1);
  assert.equal(s.els['trash-count'].textContent,'（101）');
  await s.els.trash.onclick();
  await s.click('下一頁');
  assert.equal(s.els.list.children[0].id,'row-'+earliest);
  await s.click('復原');
  assert.equal(s.els.list.children.length,100);
  assert.equal(s.els['trash-count'].textContent,'（100）');
  await s.els.inbox.onclick();
  assert.equal(s.els.list.children.length,2);
});
test('two owner surfaces contend for a write, then replay the first operation without undoing the second',async()=>{
  const target=draft();assert.equal((await post(target)).status,201);
  const embed=await adminScreen('?surface=notion&comment='+target.postId);
  const first={field:'spoiler',target:target.postId,source:'admin',value:true,operationId:uuid()};
  const firstResponse=await admin('action',first);assert.equal(firstResponse.status,200);
  const standalone=await adminScreen();
  // The embedded view still offers "mark". The other view is cancelling the flag.
  const held=Promise.withResolvers(),release=Promise.withResolvers();
  const batch=raw.COMMENTS_DB.batch.bind(raw.COMMENTS_DB);
  raw.COMMENTS_DB.batch=async statements=>{
    if(statements.length===2&&db.prepare("SELECT 1 FROM reader_lock WHERE id='write'").get()){
      held.resolve();await release.promise;
    }
    return batch(statements);
  };
  const saving=standalone.click('取消劇透');
  await held.promise;
  const next=embed.click('標記劇透');
  setTimeout(release.resolve,50);
  await Promise.all([saving,next]);
  assert.match(embed.els.status.textContent,/已儲存/);
  await standalone.els.retry.onclick();
  assert.match(standalone.els.status.textContent,/忽略重複/);
  const rows=db.prepare("SELECT source,value FROM reader_ops WHERE field='spoiler' ORDER BY seq").all();
  assert.deepEqual(rows.map(r=>[r.source,r.value]),[['admin',1],['admin',0],['notion',1]]);
  assert.equal((await (await list()).json()).items[0].spoiler,true);
});
test('a persistently busy owner control shows a recoverable error and reflects actual posting state',async()=>{
  const {els}=await adminScreen('',(action,payload)=>action==='action'
    ?Response.json({error:'busy_retry_same_request'},{status:423}):admin(action,payload));
  els.paused.checked=true;await els.paused.onchange();
  assert.equal(els.paused.checked,false);
  assert.match(els.status.textContent,/忙碌/);
  assert.doesNotMatch(els.status.textContent,/busy_retry/);
});
test('signed-in pilot UI renders comments without an isolated layout target',async()=>{
  const body=draft();assert.equal((await post(body)).status,201);
  db.prepare('UPDATE reader_settings SET paused=1').run();
  const {els,textOf}=await adminScreen();
  assert.equal(els.status.textContent,'獨立管理頁');
  assert.match(textOf(els.list),/保留原文/);
  assert.match(textOf(els.list),/以留言板主回覆/);
  assert.doesNotMatch(textOf(els.books),/隔離測試|已開放投稿/);
  assert.match(textOf(els.books),/全站暫停/);
  assert.match(textOf(els.sync),/尚無每分鐘排程紀錄/);
  const embedded=await adminScreen('?surface=notion&comment='+body.postId);
  assert.equal(embedded.els.status.textContent,'Notion 管理操作區');
  assert.equal(embedded.els.settings.hidden,true);
  assert.match(embedded.textOf(embedded.els.list),/保留原文/);
});

test('a recent comment sync cannot mask a stopped schedule or full main database',async()=>{
  const put=db.prepare('INSERT OR REPLACE INTO reader_management VALUES(?,?)');
  put.run('lastCron',String(Date.now()-185000));
  put.run('lastQueue',String(Date.now()-140000));
  put.run('lastSync',JSON.stringify({trigger:'background',finishedAt:Date.now(),errors:[]}));
  const prepare=raw.COMMENTS_DB.prepare.bind(raw.COMMENTS_DB);
  raw.COMMENTS_DB.prepare=sql=>{
    const stmt=prepare(sql);
    if(sql.includes('FROM reader_ops ORDER BY seq DESC LIMIT 60')){
      const all=stmt.all.bind(stmt);
      stmt.all=async()=>({...await all(),meta:{size_after:407000000}});
    }
    return stmt;
  };
  const {els,textOf}=await adminScreen();
  assert.match(textOf(els.sync),/超過兩分鐘沒有排程紀錄/);
  assert.match(textOf(els.sync),/最近佇列同步成功/);
  assert.match(textOf(els.sync),/接近容量上限 · 留言主庫已使用 407\.00/);
  const res=await list();
  assert.ok(!(await res.text()).includes('mainBytes'));
});
test('the first scheduled round records a distinct heartbeat even on a reported Notion failure',async()=>{
  globalThis.fetch=async()=>Response.json({public_url:'https://example.invalid'});
  const run=await managementSync(bindings(raw),'cron');
  assert.equal(run.errors[0].error,'private_management_required');
  const {management}=await (await admin('list',{})).json();
  assert.equal(management.lastCron,run.finishedAt);
  assert.equal(management.lastQueue,null);
  assert.equal(management.lastSync.errors.length,1);
});

async function readerScreen(initial={}){
  const html=await (await call(initial.home?'/home':'/reader?book='+id)).text();
  const node=()=>({hidden:false,value:'',checked:false,textContent:'',children:[],addEventListener(){},
    append(...children){this.children.push(...children);},replaceChildren(){this.children=[];},
    focus(){},reset(){},showModal(){this.open=true;},close(){this.open=false;}});
  const els=Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(m=>[m[1],node()]));
  const screen={open:true,items:[],posts:[],scripts:[],widgets:[],...initial};
  const keys=new Map(),prefix='guestbook-reader:'+id.replaceAll('-','');
  const storage={getItem:k=>keys.get(k),setItem:(k,v)=>keys.set(k,v),removeItem:k=>keys.delete(k)};
  const events={},timers=new Map();let lastRead;
  const document={readyState:'complete',addEventListener(type,fn){events[type]=fn;},querySelector:s=>els[s.slice(1)],createElement:node,
    head:{append:s=>screen.scripts.push(s)}};
  const win={setTimeout:(fn,ms)=>{if(ms===0)queueMicrotask(fn);},clearTimeout(){}};
  function ready(){
    const callbacks=new Map();
    win.turnstile={
      render:(sel,o)=>{screen.widgets.push(o.action);const key=screen.widgets.length;callbacks.set(key,o.callback);o.callback('fixture');return key;},
      remove:key=>callbacks.delete(key),reset:key=>callbacks.get(key)?.('renewed')
    };
    screen.scripts[0].onload();
  }
  const fetch=async(url,o)=>{
    const body=o.body&&JSON.parse(o.body);
    if(url==='/p2/api/auth/logout'){screen.ownerMode=false;return Response.json({loggedOut:true});}
    switch(url.pathname){
      case '/reader/api/replies':return screen.replies();
      case '/reader/api/list':if(screen.read)return lastRead=screen.read(url);
        return screen.unpublished?Response.json({error:'page_unpublished'},{status:503}):
        Response.json({canPost:screen.open,ownerMode:screen.ownerMode,closedReason:screen.open?null:'site_paused',items:screen.items});
      case '/reader/api/result':return Response.json({accepted:!!screen.accepted,id:screen.accepted?body.postId:null});
      case '/reader/api/post':
        screen.posts.push(body);
        if(screen.expired)return Response.json({error:'owner_expired'},{status:401});
        if(screen.lost)throw Error('offline');
        if(screen.conflict)return Response.json({error:'request_id_conflict'},{status:409});
        return Response.json({accepted:true,id:body.postId},{status:201});
      default:throw Error('unexpected route');
    }
  };
  new Script(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1]).runInNewContext({
    window:win,document,URL,location:new URL(base+'/reader?book='+id),localStorage:storage,
    fetch,AbortController,crypto,btoa,
    setTimeout(fn,ms){const key=Symbol();timers.set(key,{fn,ms});return key;},
    clearTimeout(key){timers.delete(key);},setInterval(fn,ms){assert.equal(ms,30000);events.interval=fn;}
  });
  const tick=async fn=>{fn();await Promise.allSettled([lastRead]);await new Promise(resolve=>setImmediate(resolve));};
  await tick(()=>{});
  return {screen,els,ready,timers,document,refresh:()=>tick(events.interval),focus:()=>tick(events.visibilitychange),
    retry:()=>tick(()=>{assert.equal(timers.size,1);const [[key,t]]=timers;assert.ok(t.ms>=1000&&t.ms<=5000);timers.delete(key);t.fn();}),
    reload:()=>els.reload.onclick(),submit:()=>els.form.onsubmit({preventDefault(){}}),
    stored:()=>keys.get(prefix+':pending')};
}
for(const home of [false,true]){
  test('owner composer and expired session stay separate from guest submissions, home='+home,async()=>{
    if(home)homeFixture();
    const item={id:uuid(),nickname:'讀者',createdAt:Date.now(),content:'想聊聊',replies:[],replyCount:0};
    const {els,screen,submit,refresh}=await readerScreen({home,ownerMode:true,items:[item]});
    assert.equal(els['owner-login'].textContent,'站主登出');
    assert.equal(els['owner-label'].hidden,false);
    assert.ok(els['guest-fields'].hidden&&els.verification.hidden);
    assert.equal(screen.scripts.length,0);
    els.content.value='我的新留言';await submit();
    els.comments.children[0].children[0].children.at(-1).children[0].onclick();
    els.content.value='回覆一下';screen.expired=true;await submit();
    assert.equal(screen.posts[0].book,home?homeId:id);
    assert.equal(screen.posts[1].replyToId,item.id);
    assert.ok(screen.posts.every(p=>p.asOwner&&!('nickname' in p)&&!('token' in p)));
    assert.equal(els.content.value,'回覆一下');
    assert.equal(els['owner-login'].textContent,'重新登入');
    screen.ownerMode=false;await refresh();await submit();
    assert.equal(screen.posts.length,2);assert.ok(els.send.disabled);
    screen.ownerMode=true;screen.expired=false;await refresh();await submit();
    assert.equal(screen.posts[2].postId,screen.posts[1].postId);
    assert.equal(els.content.value,'');assert.equal(screen.scripts.length,0);
    await els['owner-login'].onclick();
    assert.equal(els['owner-login'].textContent,'站主登入');
    assert.equal(els['guest-fields'].hidden,false);
    assert.equal(screen.scripts.length,1);
  });
  test('signed owner can post and reply on the correct board only, home='+home,async()=>{
    const f=homeFixture(),book=home?homeId:id,other=home?id:homeId;
    const send=data=>call('/reader/api/post',data,{Cookie:owner});
    const root={book,postId:uuid(),asOwner:true,content:'站主說說',spoiler:true};
    const get=async(cookie='')=>(await call('/reader/api/list?book='+book,null,{Cookie:cookie})).json();
    hook=()=>assert.fail('unexpected verification');
    assert.equal((await get()).ownerMode,false);
    assert.equal((await get(owner)).ownerMode,true);
    assert.equal((await post(root)).status,401);
    assert.equal((await post({...draft(),owner:true,nickname:'留言板主'})).status,400);
    assert.equal((await send({...draft(),owner:true,token:null})).status,403);
    assert.equal((await call('/reader/api/post',root,{Origin:'https://example.invalid',Cookie:owner})).status,403);
    assert.equal((await send({...root,content:'文'.repeat(1001)})).status,400);
    assert.equal((await send(root)).status,201);
    assert.ok((await (await send(root)).json()).duplicate);
    assert.equal((await send({...root,content:'不重複'})).status,409);
    const reply={...root,postId:uuid(),replyToId:root.postId,content:'下一則',spoiler:false};
    assert.equal((await send({...reply,book:other})).status,400);
    assert.equal((await send(reply)).status,201);
    assert.equal((await send({...reply,postId:uuid(),replyToId:reply.postId})).status,201);
    const [thread]=(await get()).items;
    assert.equal(thread.replies.length,2);assert.equal(thread.spoiler,true);
    for(const c of [thread,...thread.replies]){
      assert.equal(c.nickname,'留言板主');assert.equal(c.owner,true);assert.ok(!c.identity);
      assert.equal(c.parentId,c===thread?null:thread.id);
      assert.ok(!JSON.stringify(c).includes(ownerAuthConfig.allowedEmail));
    }
    assert.equal(db.prepare("SELECT count(*) n FROM reader_ops WHERE source='board'").get().n,3);
    assert.equal(db.prepare('SELECT sum(unread) n FROM reader_comments').get().n,0);
    const result=()=>call('/reader/api/result',root,{Cookie:owner});
    assert.ok((await (await result()).json()).accepted);
    assert.equal((await admin('action',{field:'content',operationId:uuid(),target:root.postId,value:'新內容'})).status,200);
    assert.equal((await get()).items[0].content,'新內容');
    const next={...root,postId:uuid()};
    db.prepare('UPDATE reader_books SET enabled=0 WHERE book_id=?').run(book);
    assert.equal((await send(next)).status,403);
    db.prepare('UPDATE reader_books SET enabled=1 WHERE book_id=?').run(book);
    const target=home?f.home:page,original=target.public_url;
    target.public_url=null;assert.equal((await send(next)).status,503);
    target.public_url=original;
    db.prepare('DELETE FROM owner_sessions').run();
    assert.equal((await result()).status,401);
    assert.equal((await send(next)).status,401);assert.equal(count(),3);
  });
}
test('a transient Notion failure hides comments until a fresh check recovers automatically',async()=>{
  assert.equal((await post()).status,201);
  db.prepare('UPDATE reader_settings SET paused=1').run();
  const {els,refresh,retry}=await readerScreen({read:list});
  assert.equal(els.comments.children[0].className,'thread');
  const online=globalThis.fetch;
  globalThis.fetch=async()=>new Response(null,{status:503});
  await refresh();
  assert.match(els.availability.textContent,/暫時無法確認此頁公開狀態/);
  assert.equal(els.comments.children.length,0);assert.ok(els.form.hidden);
  globalThis.fetch=online;
  await retry();
  assert.match(els.availability.textContent,/暫停投稿中/);
  assert.equal(els.comments.children[0].className,'thread');assert.ok(els.form.hidden);
});
test('an old replies failure cannot hide a more recently confirmed public page',async()=>{
  const items=[{id:uuid(),nickname:'測試',createdAt:Date.now(),content:'內容',replies:[],replyCount:4}];
  const slow=Promise.withResolvers();
  const {els,refresh}=await readerScreen({open:false,items,replies:()=>slow.promise});
  const pending=els.comments.children[0].children.at(-1).onclick();
  await refresh();
  assert.match(els.availability.textContent,/暫停投稿中/);
  slow.reject(Error('offline'));await pending;
  assert.match(els.availability.textContent,/暫停投稿中/);
  assert.equal(els.comments.children[0].className,'thread');
});
test('a second failure waits for normal polling, which must recheck publication and never submit',async()=>{
  const {screen,els,refresh,retry,timers}=await readerScreen({read:list});
  const online=globalThis.fetch;
  let reads=0;
  globalThis.fetch=async()=>{reads++;throw new DOMException('timeout','TimeoutError');};
  els.content.value='尚未送出的文字';
  await refresh();await retry();await refresh();
  assert.equal(reads,3);assert.equal(timers.size,0);
  assert.ok(els.form.hidden);assert.equal(els.comments.children.length,0);
  globalThis.fetch=online;
  const published=page.public_url;page.public_url=null;
  await refresh();assert.match(els.availability.textContent,/未公開/);assert.ok(els.form.hidden);
  page.public_url=published;
  await refresh();assert.equal(els.form.hidden,false);
  assert.equal(els.content.value,'尚未送出的文字');assert.deepEqual(screen.posts,[]);
});
test('late list and replies cannot restore content after an unpublished response',async()=>{
  const items=[{id:uuid(),nickname:'測試',createdAt:Date.now(),content:'已下架',replies:[],replyCount:4}];
  const listPending=Promise.withResolvers(),replyPending=Promise.withResolvers();
  const {screen,els,reload,timers}=await readerScreen({items,replies:()=>replyPending.promise});
  const replies=els.comments.children[0].children.at(-1).onclick();
  screen.read=()=>listPending.promise;
  const old=reload();
  screen.read=null;screen.unpublished=true;await reload();
  listPending.resolve(Response.json({items,canPost:true}));
  replyPending.resolve(Response.json({items:[],hasMore:false}));
  await Promise.all([old,replies]);
  assert.equal(els.comments.children.length,0);assert.ok(els.form.hidden);
  assert.match(els.availability.textContent,/未公開/);assert.equal(timers.size,0);
});
test('replies read while a list is pending also become stale once it replaces the thread',async()=>{
  const items=[{id:uuid(),nickname:'測試',createdAt:Date.now(),content:'舊清單',replies:[],replyCount:4}];
  const slow=Promise.withResolvers();
  const {screen,els,reload}=await readerScreen({open:false,items,replies:()=>slow.promise});
  screen.items=[];
  const fresh=reload();
  const pending=els.comments.children[0].children.at(-1).onclick();
  await fresh;
  slow.reject(Error('offline'));await pending;
  assert.match(els.availability.textContent,/暫停投稿中/);
  assert.equal(els.comments.children[0].textContent,'目前還沒有留言。');
});
test('no quick retries for withdrawn pages, invalid scope, permission failures or Notion throttling',async()=>{
  const {els,timers,refresh}=await readerScreen({read:list});
  for(const result of [Response.json({...page,public_url:null}),Response.json({...page,id:uuid()}),
    new Response(null,{status:403}),new Response(null,{status:429}),new Response(null,{status:503,headers:{'Retry-After':'60'}})]){
    globalThis.fetch=async()=>result;
    await refresh();assert.ok(els.form.hidden);assert.equal(els.comments.children.length,0);
    assert.equal(timers.size,0);
  }
});
test('a network retry does not run behind a hidden tab or supersede manual refresh',async()=>{
  const {screen,els,document,retry,timers,focus,refresh,reload}=await readerScreen();
  let calls=0;
  screen.read=async()=>{calls++;throw new TypeError('offline');};
  await refresh();assert.match(els.availability.textContent,/連線/);
  document.hidden=true;await retry();assert.equal(calls,1);assert.ok(els.form.hidden);
  document.hidden=false;screen.read=null;await focus();assert.equal(els.form.hidden,false);
  screen.read=async()=>{throw new TypeError('offline');};await refresh();assert.equal(timers.size,1);
  screen.read=null;screen.unpublished=true;await reload();assert.equal(timers.size,0);
  assert.match(els.availability.textContent,/未公開/);assert.ok(els.form.hidden);
});
test('paused reader hides the composer and verification, permits reports, reopens and fails closed',async()=>{
  const {screen,els,ready,reload}=await readerScreen({open:false});
  assert.ok(els.form.hidden);assert.equal(screen.scripts.length,0);
  assert.equal(els.comments.children[0].textContent,'目前還沒有留言。');
  screen.items=[{id:uuid(),nickname:'讀者',createdAt:Date.now(),content:'保留',replies:[],replyCount:0}];
  await reload();
  const actions=els.comments.children[0].children[0].children.at(-1);
  assert.ok(actions.children[0].disabled);
  actions.children[1].onclick();await Promise.resolve();ready();
  assert.deepEqual(screen.widgets,['report']);els['close-report'].onclick();
  screen.open=true;await reload();await reload();
  assert.deepEqual(screen.widgets,['report','comment']);assert.equal(els.form.hidden,false);
  screen.unpublished=true;await reload();
  assert.ok(els.form.hidden);assert.equal(els.comments.children.length,0);
  screen.unpublished=false;await reload();
  assert.deepEqual(screen.widgets,['report','comment','comment']);
});
test('lost submission retries the current draft under the same ID and manual clear discards pending text',async()=>{
  const {screen,els,ready,reload,submit,stored}=await readerScreen({lost:true});
  ready();els.content.value='舊草稿';await submit();assert.ok(stored());assert.ok(els.form.hidden);
  screen.lost=false;await reload();els.content.value='修改後';await submit();
  assert.deepEqual(screen.posts.map(p=>p.content),['舊草稿','修改後']);
  assert.equal(screen.posts[0].postId,screen.posts[1].postId);
  assert.equal(stored(),undefined);assert.equal(els.content.value,'');
  screen.lost=true;els.content.value='待清除';await submit();await reload();assert.ok(stored());
  els['clear-draft'].onclick();assert.equal(stored(),undefined);assert.equal(els.content.value,'');
  screen.lost=false;els.content.value='新稿';await submit();
  assert.equal(screen.posts.at(-1).content,'新稿');
  assert.notEqual(screen.posts.at(-1).postId,screen.posts.at(-2).postId);
});
test('late acceptance or conflicting earlier post never clears edited text or auto-posts twice',async()=>{
  for(const conflict of [false,true]){
    const {screen,els,ready,reload,submit,stored}=await readerScreen({lost:true});
    ready();els.content.value='上次已送出';await submit();await reload();
    els.content.value='新的想法';screen.lost=false;screen.accepted=!conflict;screen.conflict=conflict;
    await submit();
    if(conflict){assert.ok(stored());screen.accepted=true;await els['check-pending'].onclick();}
    assert.equal(screen.posts.length,conflict?2:1);assert.equal(els.content.value,'新的想法');
    assert.equal(stored(),undefined);
  }
});
