import {test,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {D1} from './local-db.mjs';
import reader,{readerTables,readerSchedule} from '../src/reader-worker.mjs';
import {readerDraft,readerLength,readerBook,readerPublic} from '../src/reader-core.mjs';
import {ownerAuthTables,ownerAuthConfig} from '../src/owner-auth.mjs';
import {authHash,authRandom} from '../src/auth-core.mjs';

const origin='https://reader.example.test';
const bookA='f0000000-0000-4000-8000-000000000013',bookB='f0000000-0000-4000-8000-000000000012';
let db,env,identity,publication,notionReads,verificationSuccess,ownerCookie;
beforeEach(async()=>{
  db=new D1();env={P2_DB:db,NOTION_TOKEN:'fixture-only'};identity=authRandom();publication=new Map([[bookA,'published'],[bookB,'published']]);notionReads=0;verificationSuccess=true;
  await readerTables(db);await ownerAuthTables(db);
  for(const [id,title] of [[bookA,'A'],[bookB,'B']])db.db.prepare('INSERT INTO reader_books(book_id,title,enabled) VALUES(?,?,1)').run(id,title);
  const owner=authRandom();ownerCookie='__Host-guestbook_owner='+owner;
  db.db.prepare('INSERT INTO owner_sessions(id,email,subject,created_at,expires) VALUES(?,?,?,?,?)').run(await authHash(owner),ownerAuthConfig.allowedEmail,'fixture-owner',Date.now(),Date.now()+1800000);
  globalThis.fetch=async(input,options)=>{
    const url=String(input);
    if(url==='https://challenges.cloudflare.com/turnstile/v0/siteverify'){assert.equal(options.method,'POST');return Response.json({success:verificationSuccess,hostname:'example.com'});}
    assert.ok(url.startsWith('https://api.notion.com/v1/pages/'));notionReads++;
    const id=url.split('/').at(-1),state=publication.get(id);
    if(state==='error')return Response.json({error:'rate_limited'},{status:429});
    if(state==='timeout')throw Error('timeout');
    return Response.json({object:'page',id,in_trash:state==='trash',public_url:state==='published'?'https://public.example.test/'+id:state==='invalid'?undefined:null});
  };
});
function request(path,body,who=identity,ip='192.0.2.1'){
  return new Request(origin+path,{method:body?'POST':'GET',headers:{...(body?{Origin:origin,'Content-Type':'application/json'}:{}),'X-Reader-Identity':who,'CF-Connecting-IP':ip},body:body?JSON.stringify(body):undefined});
}
const body=(change={})=>({book:bookA,postId:crypto.randomUUID(),nickname:'',content:'中文心得 🌸\n第二行',spoiler:false,replyToId:null,token:'XXXX.DUMMY.TOKEN.XXXX',...change});
async function send(value,who=identity,ip){const response=await reader.fetch(request('/reader/api/post',value,who,ip),env);return {status:response.status,data:await response.json()};}
async function list(book=bookA,cursor){const response=await reader.fetch(request('/reader/api/list?book='+book+(cursor?'&cursor='+cursor:'')),env);return {status:response.status,data:await response.json()};}
async function admin(field,target,value,id=crypto.randomUUID()){
  const req=request('/reader/admin/action',{field,target,value,operationId:id});req.headers.set('Cookie',ownerCookie);const response=await reader.fetch(req,env);return {status:response.status,data:await response.json()};
}
function age(){db.db.prepare('UPDATE reader_comments SET created_at=created_at-31000').run();}
async function seed({book=bookA,parent=null,target=null,spoiler=0,deleted=0,content='fixture comment'}={}){
  const id=crypto.randomUUID();db.db.prepare('INSERT INTO reader_comments(id,book_id,parent_id,reply_to_id,nickname,content,author_hash,ip_hash,display_id,created_at,spoiler,deleted,digest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,book,parent,target,'fixture',content,'fixture-'+id,'ip-fixture','TEST0001',1000,spoiler,deleted,'fixture');return id;
}

test('anonymous submission is stored once, immediately readable, and plain text keeps emoji and newline',async()=>{
  const submitted=body({owner:true,deleted:true});assert.equal((await send(submitted)).status,201);
  const result=await list();assert.equal(result.status,200);assert.equal(result.data.items[0].nickname,'匿名讀者');assert.equal(result.data.items[0].content,'中文心得 🌸\n第二行');assert.equal(result.data.items[0].owner,false);assert.equal(result.data.items[0].deleted,false);
  assert.equal(db.db.prepare('SELECT unread FROM reader_comments').get().unread,1);
});
test('retries keep a single comment while modified payloads or another author cannot reuse an ID',async()=>{
  const submitted=body();assert.equal((await send(submitted)).status,201);assert.equal((await send(submitted)).data.duplicate,true);
  assert.equal((await send({...submitted,content:'changed'})).status,409);assert.equal((await send(submitted,authRandom())).status,409);assert.equal(db.db.prepare('SELECT count(*) n FROM reader_comments').get().n,1);
});
test('receipt lookup confirms only this browser submission without leaking another author receipt',async()=>{
  const submitted=body();await send(submitted);
  for(const [who,expected] of [[identity,true],[authRandom(),false]]){
    const response=await reader.fetch(request('/reader/api/result',{book:bookA,postId:submitted.postId},who),env);assert.equal((await response.json()).accepted,expected);
  }
});
test('each read, receipt and submission checks live publication; cached success is not reused',async()=>{
  const submitted=body();await send(submitted);await list();const before=notionReads;publication.set(bookA,'unpublished');
  assert.equal((await list()).status,503);assert.equal((await send(submitted)).status,503);
  const response=await reader.fetch(request('/reader/api/result',{book:bookA,postId:submitted.postId}),env);assert.equal(response.status,503);assert.equal(notionReads-before,3);
  assert.equal(db.db.prepare('SELECT count(*) n FROM reader_comments').get().n,1);
});
test('Notion errors, timeouts, malformed publication and trash all deny both display and posting',async()=>{
  for(const state of ['error','timeout','invalid','trash']){publication.set(bookA,state);assert.equal((await list()).status,503);assert.equal((await send(body())).status,503);}
});
test('withdrawn or indeterminate publication disables all five reader endpoints and preserves existing records',async()=>{
  const root=await seed(),reply=await seed({parent:root,target:root});
  const forms=[['list?book='+bookA],['replies?book='+bookA+'&root='+root],['result',{book:bookA,postId:reply}],['post',body({replyToId:root})],['report',{book:bookA,id:crypto.randomUUID(),commentId:root,reason:'other',detail:'',token:'XXXX.DUMMY.TOKEN.XXXX'}]];
  for(const state of ['unpublished','timeout','error','invalid','trash']){
    publication.set(bookA,state);
    for(const [url,payload] of forms){
      const before=notionReads;
      const res=await reader.fetch(request('/reader/api/'+url,payload),env);
      assert.equal(res.status,503);assert.equal(notionReads,before+1);
      assert.equal(res.headers.get('cache-control'),'no-store');
      assert.deepEqual(Object.keys(await res.json()),['error']);
    }
  }
  assert.equal(db.db.prepare('SELECT count(*) n FROM reader_reports').get().n,0);
  publication.set(bookA,'published');
  const items=(await list()).data.items;assert.equal(items.length,1);assert.equal(items[0].replies.length,1);
  assert.equal(items[0].replies[0].id,reply);
});
test('book boundaries isolate listing and reject cross-book reply targets',async()=>{
  const root=body();await send(root);age();assert.equal((await list(bookB)).data.items.length,0);
  assert.equal((await send(body({book:bookB,replyToId:root.postId}))).status,400);
  assert.equal((await list('00000000-0000-4000-8000-000000000000')).status,404);
});
test('character limits count visible graphemes and enforce blank and reserved-name checks',()=>{
  assert.equal(readerLength('👩‍👩‍👧‍👧'),1);assert.equal(readerDraft(body({content:'🌸'.repeat(1000),nickname:'花'.repeat(30)})).content.length,2000);
  for(const content of ['', '   ','花'.repeat(1001)])assert.throws(()=>readerDraft(body({content})),/invalid_length/);
  for(const nickname of ['留言板主','留 言 板 主🌸','ＡＤＭＩＮ','站主'])assert.throws(()=>readerDraft(body({nickname})),/reserved_nickname/);
  assert.throws(()=>readerDraft(body({nickname:'花'.repeat(31)})),/invalid_length/);
});
test('server-side verification rejects missing tokens and unsuccessful validation before writing',async()=>{
  assert.equal((await send(body({token:''}))).status,403);verificationSuccess=false;assert.equal((await send(body())).status,403);assert.equal(db.db.prepare('SELECT count(*) n FROM reader_comments').get().n,0);
});
test('same browser must wait 30 seconds across both books and replies',async()=>{
  const root=body();await send(root);assert.equal((await send(body({book:bookB}))).status,429);assert.equal((await send(body({replyToId:root.postId}))).status,429);age();assert.equal((await send(body({replyToId:root.postId}))).status,201);
});
test('same-book public identity is stable but differs across books, with no raw IP or browser token stored',async()=>{
  await send(body());const a=(await list()).data.items[0].identity;age();await send(body());age();await send(body({book:bookB}));
  const entries=(await list()).data.items;assert.equal(entries[0].identity,a);assert.notEqual((await list(bookB)).data.items[0].identity,a);
  const text=JSON.stringify(db.db.prepare('SELECT * FROM reader_comments').all());assert.ok(!text.includes(identity));assert.ok(!text.includes('192.0.2.1'));
  assert.ok(!JSON.stringify((await list()).data).includes('author_hash'));
});
test('one-level replies can target another reply but remain under the same root in chronological order',async()=>{
  const root=body();await send(root);age();const first=body({replyToId:root.postId,nickname:'A'});await send(first);age();await send(body({replyToId:first.postId,nickname:'B'}));
  const thread=(await list()).data.items[0];assert.equal(thread.replies.length,2);assert.equal(thread.replies[1].parentId,root.postId);assert.equal(thread.replies[1].replyToName,'A');assert.ok(thread.replies[0].sequence<thread.replies[1].sequence);
});
test('10-root pagination and three-reply batches do not skip or repeat same-time entries',async()=>{
  for(let n=0;n<12;n++)await seed();const root=db.db.prepare('SELECT id FROM reader_comments ORDER BY seq DESC LIMIT 1').get().id;
  for(let n=0;n<5;n++)await seed({parent:root,target:root});
  const first=(await list()).data;assert.equal(first.items.length,10);assert.equal(first.items[0].replies.length,3);assert.equal(first.items[0].replyCount,5);
  const next=(await list(bookA,first.nextCursor)).data;assert.equal(next.items.length,2);assert.equal(new Set([...first.items,...next.items].map(row=>row.id)).size,12);
  const response=await reader.fetch(request('/reader/api/replies?book='+bookA+'&root='+root+'&cursor='+first.items[0].replies.at(-1).sequence),env);assert.equal((await response.json()).items.length,2);
});
test('deleted novel threads disappear with their last visible reply and can be restored',async()=>{
  const book=bookB,root=await seed({book,deleted:1}),other=await seed({book,deleted:1});
  const reply=await seed({book,parent:root,target:root,deleted:1});
  const replies=async()=> (await reader.fetch(request('/reader/api/replies?book='+book+'&root='+root),env)).json();
  assert.deepEqual((await list(book)).data.items,[]);
  assert.deepEqual((await replies()).items,[]);
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM reader_comments WHERE deleted=1').get().n,3);
  const regular=await seed({book}),live=await seed({book,parent:root,target:root});
  const shown=(await list(book)).data.items;
  assert.deepEqual(shown.map(c=>c.id),[regular,root]);
  assert.equal(shown[1].replyCount,1);
  assert.deepEqual(shown[1].replies.map(c=>c.id),[live]);
  assert.deepEqual((await replies()).items.map(c=>c.id),[live]);
  assert.equal((await admin('deleted',live,true)).status,200);
  assert.deepEqual((await list(book)).data.items.map(c=>c.id),[regular]);
  assert.equal((await admin('deleted',live,false)).status,200);
  assert.equal((await list(book)).data.items[1].content,'此留言已由管理員移除');
  for(const id of [root,reply,other])assert.equal((await admin('deleted',id,false)).status,200);
  assert.deepEqual((await list(book)).data.items.map(c=>c.id),[regular,other,root]);
  assert.deepEqual((await replies()).items.map(c=>c.id),[reply,live]);
});
test('novel pages skip deleted and purged entries before counting and pagination',async()=>{
  const ids=[];
  for(let n=0;n<11;n++){ids.unshift(await seed());await seed({deleted:1});}
  const root=ids[0],visible=[];
  for(let n=0;n<5;n++){
    await seed({parent:root,target:root,deleted:1});
    visible.push(await seed({parent:root,target:root}));
  }
  const purged=await seed({parent:root,target:root});
  db.db.prepare('UPDATE reader_comments SET purged=1 WHERE id IN (?,?)').run(purged,await seed());
  const first=(await list()).data,thread=first.items[0];
  assert.deepEqual(first.items.map(c=>c.id),ids.slice(0,10));
  assert.deepEqual((await list(bookA,first.nextCursor)).data.items.map(c=>c.id),ids.slice(10));
  assert.equal(thread.replyCount,5);
  assert.deepEqual(thread.replies.map(c=>c.id),visible.slice(0,3));
  const more=await reader.fetch(request('/reader/api/replies?book='+bookA+'&root='+root+'&cursor='+thread.replyCursor),env);
  const next=await more.json();
  assert.equal(next.hasMore,false);
  assert.deepEqual(next.items.map(c=>c.id),visible.slice(3));
});
test('soft deletion hides reader text but retains replies and root spoiler state; restoration preserves original',async()=>{
  const root=await seed({spoiler:1,content:'do not leak deleted original'});await seed({parent:root,target:root});
  assert.equal((await admin('deleted',root,true)).status,200);const hidden=(await list()).data.items[0];assert.equal(hidden.content,'此留言已由管理員移除');assert.equal(hidden.replies.length,1);assert.equal(hidden.spoiler,true);assert.equal(hidden.replies[0].replyToName,'已移除的留言');
  assert.ok(!JSON.stringify(hidden).includes('do not leak deleted original'));assert.equal((await admin('deleted',root,false)).status,200);assert.equal((await list()).data.items[0].content,'do not leak deleted original');
});
test('deleted roots still accept a reply and purged placeholders retain spoiler collapse metadata',async()=>{
  const root=await seed({deleted:1,spoiler:1});assert.equal((await send(body({replyToId:root}))).status,201);
  const projected=readerPublic({id:root,seq:1,parent_id:null,reply_to_id:null,deleted:1,purged:1,spoiler:1,content:'secret',nickname:'secret',display_id:'hidden',created_at:1});assert.equal(projected.spoiler,true);assert.ok(!JSON.stringify(projected).includes('secret'));
});
test('closing one book and global pause preserve reading while preventing new submissions',async()=>{
  await seed();await admin('enabled',bookA,false);assert.equal((await list()).data.items.length,1);assert.equal((await list()).data.canPost,false);assert.equal((await send(body())).status,403);
  await admin('enabled',bookA,true);await admin('paused','global',true);assert.equal((await send(body({book:bookB}))).status,403);assert.equal((await list()).data.items.length,1);
});
test('blocked browser may still report; duplicate reports stay grouped without auto-hiding a comment',async()=>{
  const root=body();await send(root);await admin('block',root.postId,1800);age();assert.equal((await send(body())).status,403);
  const report={book:bookA,id:crypto.randomUUID(),commentId:root.postId,reason:'spam',detail:'fixture report',token:'XXXX.DUMMY.TOKEN.XXXX'};
  const response=await reader.fetch(request('/reader/api/report',report),env);assert.equal(response.status,200);
  assert.equal((await reader.fetch(request('/reader/api/report',{...report,id:crypto.randomUUID()}),env)).status,200);
  assert.equal(db.db.prepare('SELECT count(*) n FROM reader_reports').get().n,1);assert.equal((await list()).data.items[0].deleted,false);
});
test('report reason is required and report throttling applies independently of posting blocks',async()=>{
  const root=await seed();const result=await reader.fetch(request('/reader/api/report',{book:bookA,id:crypto.randomUUID(),commentId:root,reason:'',detail:'',token:'XXXX.DUMMY.TOKEN.XXXX'}),env);assert.equal(result.status,400);
  for(let n=0;n<6;n++){const id=await seed();const response=await reader.fetch(request('/reader/api/report',{book:bookA,id:crypto.randomUUID(),commentId:id,reason:'other',detail:'',token:'XXXX.DUMMY.TOKEN.XXXX'}),env);assert.equal(response.status,n<5?200:429);}
});
test('private management data requires owner auth, and retried old moderation never overrides newer intent',async()=>{
  assert.equal((await reader.fetch(request('/reader/admin/list',{}),env)).status,401);
  const root=await seed(),id=crypto.randomUUID();await admin('deleted',root,true,id);await admin('deleted',root,false);await admin('deleted',root,true,id);
  assert.equal((await list()).data.items[0].deleted,false);assert.equal(db.db.prepare('SELECT count(*) n FROM reader_ops').get().n,2);
});
test('cross-site mutations are rejected and plain-text HTML is returned only as data',async()=>{
  const req=request('/reader/api/post',body());req.headers.set('Origin','https://attacker.example.test');assert.equal((await reader.fetch(req,env)).status,403);
  await send(body({content:'<img src=x onerror=alert(1)> https://example.test'}));assert.equal((await list()).data.items[0].content,'<img src=x onerror=alert(1)> https://example.test');
});
test('page IDs normalize and invalid cursor values are rejected',async()=>{
  assert.equal(readerBook(bookA.replaceAll('-','').toUpperCase()),bookA);assert.equal(readerBook('bad'),null);assert.equal((await list(bookA,'-5')).status,400);
});

test('a failure after commit is confirmed by receipt and retry never creates a second comment',async()=>{
  const fault=request('/reader/admin/fault_once',{book:bookA});fault.headers.set('Cookie',ownerCookie);assert.equal((await reader.fetch(fault,env)).status,200);
  const submitted=body();assert.equal((await send(submitted)).status,503);
  assert.equal(db.db.prepare('SELECT count(*) n FROM reader_comments').get().n,1);
  const receipt=await reader.fetch(request('/reader/api/result',{book:bookA,postId:submitted.postId}),env);assert.equal((await receipt.json()).accepted,true);
  assert.equal((await send(submitted)).data.duplicate,true);assert.equal(db.db.prepare('SELECT count(*) n FROM reader_comments').get().n,1);
});
test('IP burst limit applies across browsers and books',async()=>{
  await send(body());const row=db.db.prepare('SELECT ip_hash FROM reader_comments').get();
  for(let i=0;i<19;i++){const id=await seed();db.db.prepare('UPDATE reader_comments SET ip_hash=?,created_at=? WHERE id=?').run(row.ip_hash,Date.now(),id);}
  assert.equal((await send(body({book:bookB}),authRandom())).status,429);
});

import {managementSync,managementTables,managementAction} from '../src/management.mjs';
test('owner replies stay single-level, editing is owner-only and retry cannot undo a later edit',async()=>{
  const root=await seed(),child=await seed({parent:root,target:root});
  const id=crypto.randomUUID(),edit=crypto.randomUUID();
  await admin('paused','global',true);
  assert.equal((await admin('reply',child,'第一次',id)).status,200);
  assert.equal((await admin('content',child,'試圖改動讀者')).status,403);
  await admin('content',id,'編輯一',edit);
  await managementAction(env,{source:'notion',target:id,field:'content',value:'編輯二',operationId:crypto.randomUUID()},{email:'owner'});
  await admin('content',id,'編輯一',edit);await admin('reply',child,'第一次',id);
  const replies=(await list()).data.items[0].replies;
  assert.equal(replies.length,2);
  const row=replies[1];assert.equal(row.nickname,'留言板主');assert.equal(row.owner,true);assert.equal(row.edited,true);assert.equal(row.content,'編輯二');assert.equal(row.replyToId,child);
});
test('private Notion mirror round trip, trash, restoration, original repair and stale conflict',async()=>{
  const root=await seed();await managementTables(db);
  db.db.prepare('INSERT INTO reader_management VALUES(?,?)').run('config',JSON.stringify({dataSourceId:'test',origin}));
  const pages=[];let failOnce=true;
  globalThis.fetch=async(input,options)=>{
    const url=String(input),payload=options.body?JSON.parse(options.body):null;
    if(new URL(url).pathname.endsWith('/query'))return Response.json({results:pages.filter(p=>!p.in_trash).map(p=>({id:p.id,properties:{},parent:p.parent}))});
    if(url.endsWith('/pages')){
      pages.push({...payload,id:'page-id',public_url:null,in_trash:false});
      if(failOnce){failOnce=false;throw Error('lost response');}
    }
    if(options.method==='PATCH'){
      if(payload.properties)Object.assign(pages[0].properties,payload.properties);
      if('in_trash' in payload)pages[0].in_trash=payload.in_trash;
    }
    return Response.json(pages[0]);
  };
  const sync=async()=>{const result=await managementSync(env);assert.deepEqual(result.errors,[]);};
  const row=()=>db.db.prepare('SELECT * FROM reader_comments WHERE id=?').get(root);
  assert.equal((await managementSync(env)).errors.length,1);await sync();
  assert.equal(pages.length,1);const page=pages[0],p=page.properties;
  assert.equal(p.未讀.checkbox,true);assert.ok(page.children[1].embed.url.includes(root));
  p.未讀.checkbox=false;p.劇透.checkbox=true;p.讀者原文.rich_text[0].text.content='被修改';await sync();
  assert.equal(row().unread,0);assert.equal(row().spoiler,1);assert.equal(p.讀者原文.rich_text[0].text.content,'fixture comment');
  page.in_trash=true;await sync();assert.equal(row().deleted,1);
  page.in_trash=false;await sync();assert.equal(row().deleted,0);
  p.狀態.select.name='已刪除';await admin('deleted',root,false);await sync();
  assert.equal(row().deleted,0);assert.equal(p.狀態.select.name,'顯示');
  await admin('deleted',root,true);await sync();assert.equal(p.狀態.select.name,'已刪除');
  await sync();assert.equal(row().deleted,1);
});

test('Notion polling reaches records beyond the first 25 even without local changes',async()=>{
  await managementTables(db);
  db.db.prepare('INSERT INTO reader_management VALUES(?,?)').run('config',JSON.stringify({dataSourceId:'test',origin}));
  const pages=[];
  for(let i=0;i<26;i++){
    const id=await seed();
    const prop=value=>({rich_text:[{plain_text:value}]});
    pages.push({id,parent:{data_source_id:'test'},public_url:null,in_trash:false,properties:{
      劇透:{checkbox:i===25},未讀:{checkbox:true},站主:{checkbox:false},已編輯:{checkbox:false},
      同步版本:{number:0},狀態:{select:{name:'顯示'}},同步狀態:prop('已同步'),讀者原文:prop('fixture comment'),
      暱稱:prop('fixture'),留言ID:prop(id),文章ID:prop(bookA),回覆對象:prop('')
    }});
    db.db.prepare('INSERT INTO reader_mirrors(comment_id,page_id,version,snapshot,mirrored_at) VALUES(?,?,0,?,?)')
      .run(id,id,JSON.stringify({deleted:false,spoiler:false,unread:true,trash:false}),i+1);
  }
  globalThis.fetch=async(input,options)=>{
    if(new URL(input).pathname.endsWith('/query')){
      const fields=new URL(input).searchParams.getAll('filter_properties');
      for(const name of ['title',...Object.keys(pages[0].properties)])assert.ok(fields.includes(name));
      return Response.json({results:pages});
    }
    assert.equal(options.method,'PATCH');assert.ok(String(input).endsWith(pages[25].id));
    Object.assign(pages[25].properties,JSON.parse(options.body).properties);return Response.json(pages[25]);
  };
  for(let i=0;i<2;i++){
    const run=await managementSync(env);
    assert.deepEqual(run.errors,[]);assert.equal(run.supplemental,0);assert.equal(run.unchanged,i?24:25);
  }
  assert.equal(db.db.prepare('SELECT spoiler FROM reader_comments WHERE id=?').get(pages[25].id).spoiler,1);
});
test('idle poll uses two D1 calls, still detects tampering and respects a busy lease',async()=>{
  const root=await seed();await managementTables(db);
  db.db.prepare('INSERT INTO reader_management VALUES(?,?)').run('config',JSON.stringify({dataSourceId:'test',origin}));
  let page,reads=0;
  globalThis.fetch=async(url,opts)=>{
    const payload=opts.body&&JSON.parse(opts.body);reads++;
    if(new URL(url).pathname.endsWith('/query'))return Response.json({results:page?[page]:[]});
    if(String(url).endsWith('/pages'))page={...payload,id:'test-id',in_trash:false,parent:{data_source_id:'test'},public_url:null};
    if(opts.method==='PATCH')Object.assign(page.properties,payload.properties);
    return Response.json(page);
  };
  assert.equal((await managementSync(env)).synced,1);
  db.db.prepare("INSERT INTO reader_sync_lock VALUES('sync','other',?)").run(Date.now()+60000);
  assert.equal(await managementSync(env),undefined);assert.equal(reads,2);
  db.db.exec('DELETE FROM reader_sync_lock');
  let calls=0;
  const original=db.batch.bind(db);
  db.batch=async stmts=>{calls++;return original(stmts);};
  const idle=await managementSync(env);
  assert.equal(idle.unchanged,1);assert.equal(calls,2);assert.equal(reads,3);
  page.properties.讀者原文.rich_text[0].text.content='edited';
  page.properties.劇透.checkbox=true;
  const changed=await managementSync(env);
  assert.deepEqual(changed.errors,[]);assert.equal(changed.unchanged,0);
  assert.equal(page.properties.讀者原文.rich_text[0].text.content,'fixture comment');
  assert.equal(db.db.prepare('SELECT spoiler FROM reader_comments WHERE id=?').get(root).spoiler,1);
  assert.equal((await managementSync(env)).unchanged,1);
});

test('a Notion entry older than 100 comments stays manageable and admin pages do not overlap',async()=>{
  const root=await seed();
  for(let i=0;i<101;i++)await seed({parent:root,target:root});
  await seed();
  async function getPage(body){
    const req=request('/reader/admin/list',body);req.headers.set('Cookie',ownerCookie);
    const res=await reader.fetch(req,env);assert.equal(res.status,200);return res.json();
  }
  for(const focus of [null,root]){
    const first=await getPage({focus}),second=await getPage({focus,before:first.next});
    if(focus)assert.equal(first.comments[0].id,root);
    const all=[...first.comments,...second.comments].map(c=>c.id);
    assert.equal(all.length,focus?102:103);assert.equal(new Set(all).size,all.length);assert.equal(second.next,null);
  }
});

import {archiveStatus,archiveTick,writeArchive,readArchive,restoreDrill,checkAlarm,testOwnerMail} from '../src/recovery.mjs';
import {reconcileErased} from '../src/management.mjs';
async function vaultFixture(){
  env.READER_BACKUP=new D1();await managementTables(db);
  return env.READER_BACKUP;
}
const adminActor={email:'test@example.invalid'};
test('queue handoff only skips inline fallback on a recent acknowledgement and a successful send',async()=>{
  await vaultFixture();await seed();
  let calls=0,waits=0,ok=true,lastQueue=0;
  const run=async()=>{calls++;return {lastQueue,errors:[]};};
  const pause=async ms=>{assert.ok(ms>0&&ms<=30000);waits++;};
  env.READER_POLL={send:async(body,options)=>{
    assert.deepEqual(Object.keys(body),['kind','start']);assert.equal(options.delaySeconds,30);
    if(!ok)throw Error('quota');
  }};
  await readerSchedule(env,run,pause);assert.equal(calls,2);
  lastQueue=Date.now()-30000;
  await readerSchedule(env,run,pause);assert.equal(calls,3);
  ok=false;await readerSchedule(env,run,pause);assert.equal(calls,5);
  ok=true;lastQueue=Date.now()-100000;await readerSchedule(env,run,pause);assert.equal(calls,7);
  assert.equal(waits,3);
});
test('queue coalesces ticks, rejects stale messages and retries lock contention',async()=>{
  await vaultFixture();
  db.db.prepare('INSERT INTO reader_management VALUES(?,?)').run('config',JSON.stringify({dataSourceId:'test',origin}));
  let retries=0;
  const tick=age=>({body:{kind:'poll',start:Date.now()-age}});
  const run=messages=>reader.queue({messages,retryAll:()=>retries++},env);
  const last=()=>db.db.prepare("SELECT value FROM reader_management WHERE key='lastQueue'").get();
  await run([tick(60000),{body:{kind:'purge'}}]);assert.equal(last(),undefined);
  db.db.prepare("INSERT INTO reader_sync_lock VALUES('sync','busy',?)").run(Date.now()+60000);
  await run([tick(30000)]);assert.equal(retries,1);assert.equal(last(),undefined);
  db.db.exec('DELETE FROM reader_sync_lock');
  await run([tick(30000),tick(30001)]);assert.ok(Number(last().value)>0);
});
const purgeCommand=(target,deletion)=>({target,field:'purge',value:'永久清除 '+target.slice(0,8),deletion,operationId:crypto.randomUUID()});
test('archive and drill require owner and refuse unsupported destructive modes',async()=>{
  await vaultFixture();
  for(const mode of ['drill','status','restore']){
    const req=request('/reader/admin/archive',{mode});
    assert.equal((await reader.fetch(req,env)).status,401);
  }
  const req=request('/reader/admin/archive',{mode:'restore'});req.headers.set('Cookie',ownerCookie);
  assert.equal((await reader.fetch(req,env)).status,400);
});
test('Taipei midnight rollover retains 30 days, no auth data or drill residue, retries once per day',async()=>{
  const vault=await vaultFixture(),now=Date.parse('2026-12-01T15:59:59Z');
  await seed();
  await archiveTick(env,{errors:[]},now);await archiveTick(env,{errors:[]},now+500);
  assert.equal((await archiveStatus(env)).archives.length,1);
  await archiveTick(env,{errors:[]},now+1000);
  assert.equal((await archiveStatus(env)).archives[0].date,'2026-12-02');
  for(let i=2;i<=33;i++)await archiveTick(env,{errors:[]},now+i*86400000);
  const status=await archiveStatus(env);
  assert.equal(status.archives.length,30);
  assert.equal(vault.db.prepare('SELECT count(DISTINCT day) n FROM chunks').get().n,30);
  const day=status.archives[0].day;
  assert.ok(!JSON.stringify(await readArchive(vault,day)).includes('fixture-owner'));
  await restoreDrill(vault,day);assert.equal(vault.db.prepare('SELECT count(*) n FROM drill_comments').get().n,0);
  assert.equal((await archiveStatus(env)).drill.comments,1);
});
test('older backups cannot resurrect parent text, owner edit revisions, or report details',async()=>{
  const vault=await vaultFixture();
  const root=await seed({content:'erase parent',spoiler:1}),id=crypto.randomUUID();
  await admin('reply',root,'erase owner original',id);
  await admin('content',id,'erase owner edit');
  const child=await seed({parent:root,target:id,content:'preserve child'});
  db.db.prepare("INSERT INTO reader_reports(id,comment_id,book_id,author_hash,ip_hash,reason,detail,created_at) VALUES(?,?,?,'h','i','spam','erase report',1)").run(crypto.randomUUID(),root,bookA);
  const {day}=await writeArchive(env);
  for(const target of [root,id]){
    const deletion=crypto.randomUUID(),op=purgeCommand(target,deletion);
    await assert.rejects(managementAction(env,op,adminActor),/confirmation/);
    await admin('deleted',target,true,deletion);
    await assert.rejects(managementAction(env,{...op,deletion:'old'},adminActor),/stale_deletion/);
    await assert.rejects(managementAction(env,{...op,value:true},adminActor),/confirmation/);
    await managementAction(env,op,adminActor);
    assert.ok((await managementAction(env,op,adminActor)).duplicate);
    assert.equal((await admin('deleted',target,false)).status,409);
  }
  const state=await readArchive(vault,day);
  assert.ok(!JSON.stringify(state).includes('erase '));assert.equal(state.comments[0].spoiler,1);
  assert.equal(state.comments[2].id,child);assert.equal(state.comments[2].content,'preserve child');
  assert.equal(state.ops.filter(x=>x.field==='purge').length,2);
  assert.equal((await restoreDrill(vault,day)).purged,2);
  db.db.prepare("UPDATE reader_comments SET purged=0,content='old snapshot' WHERE id=?").run(root);
  await reconcileErased(env);
  assert.equal(db.db.prepare('SELECT content FROM reader_comments WHERE id=?').get(root).content,'');
  for(const t of ['reader_ops','reader_reports','reader_comments'])assert.ok(!JSON.stringify(db.db.prepare('SELECT * FROM '+t).all()).includes('erase '));
});
test('backup corruption stops drill, split Unicode survives and a failed transaction preserves old archive',async()=>{
  const vault=await vaultFixture();
  for(let i=0;i<120;i++)await seed({content:'💬'.repeat(1000)});
  const {day}=await writeArchive(env);
  assert.ok(vault.db.prepare('SELECT parts FROM daily').get().parts>1);
  vault.db.exec("CREATE TRIGGER fault BEFORE INSERT ON chunks BEGIN SELECT RAISE(ABORT,'full'); END;");
  await assert.rejects(writeArchive(env),/full/);
  assert.equal((await restoreDrill(vault,day)).comments,120);
  vault.db.exec("UPDATE chunks SET body='broken' WHERE part=0");
  await assert.rejects(restoreDrill(vault,day),/invalid_digest/);
  assert.equal(db.db.prepare('SELECT count(*) n FROM reader_comments').get().n,120);
});
test('sustained failure, failed email retry, deduplication, one recovery and no unconfigured sends',async()=>{
  const sent=[];let fail=true;
  const mail={READER_FROM:'n@example.invalid',READER_TO:'t@example.invalid',READER_MAIL:{send:async m=>{if(fail)throw Error();sent.push(m);return {messageId:'mock'};}}};
  let state;
  const tick=async (failed,now)=>state=await checkAlarm(mail,state,failed,'同步',now);
  await tick(true,0);await tick(true,299999);assert.equal(sent.length,0);
  await tick(true,300000);assert.ok(state.pending);fail=false;
  await tick(true,360000);await tick(true,420000);assert.equal(sent.length,1);
  await tick(false,500000);await tick(false,600000);
  assert.equal(sent.length,2);assert.match(sent[1].subject,/恢復/);
  assert.ok((await checkAlarm({}, {since:0},true,'備份',400000)).pending);
});
function mockMail(send){
  Object.assign(env,{READER_FROM:'worker@example.invalid',READER_TO:'owner@example.invalid',READER_MAIL:{send}});
}
test('mail test is owner-only, same-origin, fixed destination, and serialized across tabs',async()=>{
  const sent=[];
  const post=async(auth=true,foreign=false)=>{
    const req=request('/reader/admin/archive',{mode:'test-mail',to:'override@example.invalid',text:'override'});
    if(auth)req.headers.set('Cookie',ownerCookie);
    if(foreign)req.headers.set('Origin','https://other.example.invalid');
    return reader.fetch(req,env);
  };
  assert.equal((await (await post()).json()).result,'disabled');
  mockMail(async m=>{sent.push(m);return {messageId:'mock'};});
  assert.equal((await post(false)).status,401);
  assert.equal((await post(true,true)).status,403);
  const requests=await Promise.all([post(),post()].map(async p=>(await (await p).json()).result));
  assert.deepEqual(requests.sort(),['accepted','cooldown']);
  assert.equal(sent.length,1);assert.equal(sent[0].to,env.READER_TO);
  assert.ok(!JSON.stringify(sent).includes('override'));
  const state=await archiveStatus(env);
  assert.ok(state.unavailable&&state.mail);assert.equal(state.mailTest.result,'accepted');
  assert.ok(!JSON.stringify(state).includes('@'));
  const at=state.mailTest.at+600000;
  assert.equal((await testOwnerMail(env,at-1)).result,'cooldown');
  const results=await Promise.all([testOwnerMail(env,at),testOwnerMail(env,at)]);
  assert.deepEqual(results.map(r=>r.result).sort(),['accepted','cooldown']);
  assert.equal(sent.length,2);
});
test('mail failures back off, expire on recovery, and do not leak provider details',async()=>{
  let calls=0,state;
  mockMail(async()=>{if(++calls===1)throw Error('internal detail');return {};});
  const tick=async(now,failed=true)=>state=await checkAlarm(env,state,failed,'備份',now);
  await tick(0);await tick(300000);await tick(359999);
  assert.equal(calls,1);assert.ok(!JSON.stringify(state).includes('internal detail'));
  await tick(360000);assert.equal(state.retryAt,480000);assert.equal(state.lastMail.accepted,false);
  await tick(420000);assert.equal(calls,2);
  await tick(440000,false);await tick(480000,false);
  assert.equal(calls,2);assert.ok(!state.pending&&!state.sent);
});
test('real scheduler state separates backup and sync, continues when vault is offline, retries recovery once',async()=>{
  await managementTables(db);
  const sent=[];let failRecovery=true;
  mockMail(async m=>{if(m.subject.includes('恢復')&&failRecovery){failRecovery=false;throw Error();}sent.push(m);return {messageId:'mock'};});
  const tick=(now,errors=[])=>archiveTick(env,{errors},now);
  await tick(0,['private']);await tick(300000,['private']);await tick(360000,['private']);
  assert.equal(sent.length,2);assert.ok(!JSON.stringify(sent).includes('private'));
  const state=await archiveStatus(env);assert.ok(state.unavailable&&state.monitor.notion.sent&&state.monitor.backup.sent);
  await tick(420000);await tick(480000);
  assert.equal(sent.length,3);assert.match(sent[2].subject,/Notion 同步已恢復/);
  assert.match(sent[2].text,/1970-01-01 08:00:00/);
  env.READER_BACKUP=new D1();await tick(540000);await tick(600000);
  assert.equal(sent.length,4);assert.match(sent[3].subject,/每日備份已恢復/);
});
test('purged Notion trash page retains a scrubbed stub, never restores original fields',async()=>{
  await vaultFixture();const root=await seed({content:'private',spoiler:1});
  db.db.prepare('INSERT INTO reader_management VALUES(?,?)').run('config',JSON.stringify({dataSourceId:'test',origin}));
  let page;
  globalThis.fetch=async(url,options)=>{
    const p=options.body?JSON.parse(options.body):null;
    if(String(url).endsWith('/query'))return Response.json({results:[]});
    if(String(url).endsWith('/pages'))page={...p,id:'mock',public_url:null,in_trash:false};
    if(options.method==='PATCH'){
      if('in_trash' in p)page.in_trash=p.in_trash;
      if(p.properties)Object.assign(page.properties,p.properties);
    }
    return Response.json(page);
  };
  const sync=async()=>assert.deepEqual((await managementSync(env,'background',root)).errors,[]);
  await sync();page.in_trash=true;await sync();
  const del=db.db.prepare("SELECT id FROM reader_ops WHERE field='deleted'").get().id;
  await managementAction(env,purgeCommand(root,del),adminActor);await sync();
  assert.equal(page.in_trash,false);assert.ok(!JSON.stringify(page).includes('private'));
  assert.deepEqual(page.properties.暱稱.rich_text,[]);assert.equal(page.properties.同步狀態.rich_text[0].text.content,'已永久清除');
  page.properties.狀態.select.name='顯示';await sync();assert.equal(page.properties.狀態.select.name,'已刪除');
});
