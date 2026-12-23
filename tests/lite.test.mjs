import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {D1} from './local-db.mjs';
import {authHash,authRandom} from '../src/auth-core.mjs';
import {compile,json,settings,proTemplate} from '../scripts/build.mjs';
import {Script} from 'node:vm';
const c={...json('config.example.json'),origin:'https://chat.sample.org',issuer:'https://sample.cloudflareaccess.com',
  publicOrigin:'https://sample.notion.site',ownerEmail:'admin@sample.invalid',homeId:crypto.randomUUID(),ownerName:'小幫手',
  turnstileSiteKey:crypto.randomUUID(),audience:'c'.repeat(64)};
test('Reject untrusted settings and secret leakage into vars',()=>{
  settings(c);
  for(const patch of [{origin:'http://example.com'},{additionalOrigin:'*'},{ownerName:'</script>'},{title:'a$&'},{button:'red;'},{NOTION_TOKEN:'x'},{issuer:'https://fake.org'}])
    assert.throws(()=>settings({...c,...patch}));
});
test('Lite installs from generated SQL, isolates boards and enforces owner-only visibility',async t=>{
  const {config}=await compile(c,false,'build/test');
  const {default:worker}=await import('../build/test/runtime/worker.mjs?lite');
  function load(name){
    const d=new D1();const sql=readFileSync('build/test/'+name+'.sql','utf8');
    d.db.exec(sql);assert.throws(()=>d.db.exec(sql));return d;
  }
  const db=load('main'),env={...config.vars,COMMENTS_DB:db,READER_BACKUP:load('backup'),TURNSTILE_SECRET:crypto.randomUUID()};
  const owner=authRandom(),identity=authRandom(),board=crypto.randomUUID();
  await db.prepare('INSERT INTO owner_sessions VALUES(?,?,?,?,?)').bind(await authHash(owner),c.ownerEmail,'test',Date.now(),Date.now()+50000).run();
  const request=(path,body,admin=false)=>worker.fetch(new Request(c.origin+path,{
    method:body?'POST':'GET',body:body&&JSON.stringify(body),headers:{Origin:c.origin,'Content-Type':'application/json',
      'X-Reader-Identity':identity,Cookie:admin?'__Host-guestbook_owner='+owner:''}}),env);
  const list=id=>request('/reader/api/list?book='+id);
  const verify=t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    return Response.json({success:true,action:'comment',hostname:'chat.sample.org'});
  });
  for(const path of ['/reader','/home','/reader/admin','/p2']){
    const html=await (await request(path)).text();
    assert.ok(!html.includes(c.ownerEmail));
    new Script(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1]);
    if(path==='/home')assert.ok(html.includes(c.chatTitle)&&html.includes(c.ownerName));
  }
  assert.equal((await list(board)).status,404);
  const create={mode:'create',operationId:board,title:'第一篇'};
  const control=(body,admin=true)=>request('/reader/admin/boards',body,admin);
  assert.equal((await control(create,false)).status,401);
  assert.equal((await control(create)).status,200);
  assert.equal((await (await control(create)).json()).duplicate,true);
  assert.equal((await control({...create,title:'另一篇'})).status,409);
  const data=await (await request('/reader/admin/list',{},true)).json();
  assert.equal(data.lite,true);assert.equal(data.books.length,2);
  const post={postId:crypto.randomUUID(),nickname:'',content:'你好 🌻',spoiler:false,book:board,token:'mock'};
  assert.equal((await request('/reader/api/post',{...post,asOwner:true})).status,401);
  assert.equal((await request('/reader/api/post',post)).status,201);
  assert.equal((await request('/reader/api/post',{...post,postId:crypto.randomUUID(),replyToId:post.postId,asOwner:true},true)).status,201);
  assert.deepEqual((await (await list(c.homeId)).json()).items,[]);
  for(const visible of [false,true]){
    assert.equal((await control({mode:'visible',target:board,operationId:crypto.randomUUID(),visible})).status,200);
    assert.equal((await list(board)).status,visible?200:404);
  }
  const {items}=await (await list(board)).json();
  assert.equal(items[0].replies[0].nickname,c.ownerName);
  assert.equal(items[0].replies[0].owner,true);
  assert.equal(verify.mock.callCount(),1);
  await worker.scheduled({},env,{});
  const history=await (await request('/reader/admin/archive',{mode:'status'},true)).json();
  assert.equal(history.archives.length,1);
  assert.equal((await request('/reader/admin/archive',{mode:'drill',day:history.archives[0].day},true)).status,200);
  env.ACCESS_AUD='e'.repeat(64);
  assert.equal((await list(board)).status,503);
});
test('Pro generates separate storage and a disabled-by-default discovery schedule',async()=>{
  const ids=Object.fromEntries(Object.keys(proTemplate).map(k=>[k,k==='NEW_BOOKS_FROM'?'':crypto.randomUUID()]));
  const {config}=await compile({...c,...ids,mode:'pro'},false,'build/test');
  assert.equal(config.queues.consumers.length,1);
  assert.ok(!config.vars.NEW_BOOKS_FROM);
  const db=new D1();db.db.exec(readFileSync('build/test/main.sql','utf8'));
  assert.equal((await db.prepare('SELECT paused FROM reader_settings').first()).paused,1);
  assert.equal((await db.prepare('SELECT book_id FROM reader_books').first()).book_id,c.homeId);
});
