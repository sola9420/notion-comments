import {test,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {D1} from './local-db.mjs';
import reader,{readerTables} from '../src/reader-worker.mjs';
import {readerTestParent} from '../src/reader-core.mjs';
import {managementTables,managementAction} from '../src/management.mjs';
import {catalogSetup,catalogTick,catalogStatus,catalogLayout} from '../src/catalog.mjs';

const origin='https://probe.example.invalid';
let db,env,id,page,api,blocks,appends,fail,cfg,visible;
beforeEach(async()=>{
  db=new D1();env={P2_DB:db};await readerTables(db);await managementTables(db);
  id=crypto.randomUUID();blocks=[];appends=0;fail='';visible=false;
  cfg={source:crypto.randomUUID(),database:crypto.randomUUID(),sample:id};
  page={id,in_trash:false,public_url:null,object:'page',parent:{data_source_id:cfg.source},properties:{書名:{title:[{plain_text:'樣本'}]},開放留言:{checkbox:false},留言區狀態:{select:{name:'已停用'}}}};
  api=async(path,method='GET',body)=>{
    if(path==='pages/'+readerTestParent)return {id:readerTestParent,in_trash:false,public_url:visible?'https://example.invalid':null};
    if(path.startsWith('blocks/'+readerTestParent+'/'))return {results:[],has_more:false};
    if(path==='databases')return {id:cfg.database,parent:body.parent,data_sources:[{id:cfg.source}],public_url:null};
    if(path==='data_sources/'+cfg.source)return {parent:{database_id:cfg.database},properties:{書名:{title:{}},開放留言:{checkbox:{}},留言區狀態:{select:{}}}};
    if(path.endsWith('/query'))return {results:[]};
    if(path==='pages')return structuredClone(page);
    if(path.startsWith('data_sources/'+cfg.source+'/query?'))return {results:[structuredClone(page)],has_more:false};
    if(path==='pages/'+id){
      if(method==='PATCH')Object.assign(page.properties,body.properties);
      return structuredClone(page);
    }
    if(path.startsWith('blocks/'+id+'/children')){
      if(method==='PATCH'){
        appends++;blocks.push(...body.children);
        if(fail==='lost')throw Error('lost');
        return {results:body.children};
      }
      if(fail==='read')throw Error('failed');
      if(fail==='close')page.properties.開放留言.checkbox=false;
      if(fail==='paged'&&!path.includes('start_cursor'))return {results:[],has_more:true,next_cursor:'more'};
      return {results:blocks,has_more:false};
    }
    throw Error('unexpected '+path);
  };
});
const setup=()=>catalogSetup(env,origin,api);
const scan=()=>catalogTick(env,api);
const state=()=>db.db.prepare('SELECT * FROM reader_books WHERE book_id=?').get(id);
const enable=()=>page.properties.開放留言.checkbox=true;
async function layoutFixture(){
  await setup();
  const template=crypto.randomUUID(),target=crypto.randomUUID(),embed=crypto.randomUUID();
  const sample=structuredClone(page);sample.id=target;
  sample.properties.書名.title[0].plain_text='隔離樣本｜保留內文與高度';
  const original={type:'paragraph',paragraph:{rich_text:[{plain_text:'這段原有心得應該保留在留言框上方。'}]}};
  const parts=[original];let layout,writes=0;
  const fake=async(path,method='GET',body)=>{
    if(path==='databases/'+cfg.database)return {parent:{page_id:readerTestParent},public_url:null,data_sources:[{id:cfg.source}]};
    if(path==='pages'&&body.parent.page_id){layout=body.children[0];return {id:template};}
    if(path==='pages')return sample;
    if(path==='pages/'+template)return {parent:{page_id:readerTestParent},in_trash:false,public_url:null,properties:{title:{title:[{plain_text:'留言框高度範本｜隔離測試'}]}}};
    if(path.startsWith('blocks/'+template+'/'))return {results:[layout],has_more:false};
    if(path.startsWith('blocks/'+target+'/'))return {results:structuredClone(parts),has_more:false};
    if(path==='pages/'+target&&method==='GET')return sample;
    if(path==='pages/'+id&&body?.template){
      writes++;
      blocks.push({...layout,id:embed});
      if(fail==='lost')throw Error('lost');
      if(fail==='switch')page.properties.開放留言.checkbox=false;
      return page;
    }
    if(path==='pages/'+target&&method==='PATCH'){
      assert.deepEqual(body,{template:{type:'template_id',template_id:template}});
      writes++;if(fail!=='delay')parts.push({...layout,id:embed});
      if(fail==='lost')throw Error('lost');
      return sample;
    }
    if(path==='blocks/'+embed&&method==='PATCH'){
      if(body.embed.url===origin+'/reader?book='+id)return blocks[0]={...blocks[0],...body};
      assert.deepEqual(body,{embed:{url:origin+'/reader?book='+target}});
      return parts[1]={...parts[1],...body};
    }
    return api(path,method,body);
  };
  const run=()=>catalogLayout(env,origin,'testLayout',fake);
  await catalogLayout(env,origin,'prepareLayout',fake);
  return {parts,sample,run,scan:()=>catalogTick(env,fake),writes:()=>writes};
}
test('checked layout propagates on opt-in, retries only URL after interruption, and survives off/on',async()=>{
  const f=await layoutFixture();await f.run();enable();fail='lost';
  assert.equal((await f.scan()).errors.length,1);assert.equal(blocks.length,1);
  fail='';assert.equal((await f.scan()).added,1);assert.equal(blocks[0].embed.url,origin+'/reader?book='+id);
  page.properties.開放留言.checkbox=false;await f.scan();enable();await f.scan();
  assert.equal(f.writes(),2);assert.equal(appends,0);assert.equal(blocks.length,1);
  blocks=[];await f.scan();assert.equal(blocks[0].embed.url,origin+'/reader?book='+id);assert.equal(f.writes(),3);
});
test('unchecking during the merge leaves an inert frame and no new posting permission',async()=>{
  const f=await layoutFixture();await f.run();enable();fail='switch';
  assert.equal((await f.scan()).closed,1);assert.equal(state().enabled,0);
  assert.equal(blocks[0].embed.url,origin+'/reader/layout-preview');
  enable();await f.scan();assert.equal(state().enabled,1);assert.equal(f.writes(),2);
});
test('existing frames are not overwritten or duplicated when layout is available',async()=>{
  const f=await layoutFixture();await f.run();enable();
  blocks=[{type:'embed',embed:{url:origin+'/reader?book='+id}}];assert.equal((await f.scan()).ready,1);
  blocks.push({type:'embed',embed:{url:origin+'/reader/layout-preview'}});
  assert.equal((await f.scan()).errors[0].error,'conflicting_embed');assert.equal(f.writes(),1);
});
test('height test merges once after lost response and updates only the copied embed',async()=>{
  const f=await layoutFixture();fail='lost';await assert.rejects(f.run(),/lost/);
  fail='';assert.equal((await f.run()).checked,true);await f.run();assert.equal(f.writes(),1);assert.equal(f.parts.length,2);
});
test('pending height requests never append a second template and refuse a published target',async()=>{
  const f=await layoutFixture();fail='delay';await assert.rejects(f.run(),/layout_pending/);await assert.rejects(f.run(),/layout_pending/);
  f.sample.public_url='https://example.invalid';await assert.rejects(f.run(),/sample_properties_changed/);assert.equal(f.writes(),1);
});
test('catalog setup is restricted to the private test parent, fixed origin and authenticated owner',async()=>{
  await assert.rejects(catalogSetup(env,'https://example.invalid',api),/isolated_origin/);
  visible=true;await assert.rejects(setup(),/private_parent/);visible=false;
  const res=await reader.fetch(new Request(origin+'/reader/admin/catalog',{method:'POST',headers:{origin},body:'{"mode":"setup"}'}),env);
  assert.equal(res.status,401);
  assert.deepEqual(await setup(),cfg);assert.deepEqual(await setup(),cfg);
});
test('opt in, rename, repeat, repair, close, preserve threads and reject conflicting admin switch',async()=>{
  await setup();await scan();assert.equal(state().enabled,0);assert.equal(appends,0);
  enable();assert.equal((await scan()).added,1);assert.equal(state().enabled,1);
  assert.equal(blocks[0].embed.url,origin+'/reader?book='+id);
  page.properties.書名.title[0].plain_text='改名';fail='paged';await scan();assert.equal(state().title,'改名');assert.equal(appends,1);
  blocks=[];await scan();assert.equal(appends,2);
  db.db.prepare("INSERT INTO reader_comments(id,book_id,nickname,content,author_hash,ip_hash,display_id,created_at,digest) VALUES(?,?,'讀者','保留','hash','hash','id',1,'digest')").run(crypto.randomUUID(),id);
  page.properties.開放留言.checkbox=false;await scan();assert.equal(state().enabled,0);assert.equal(blocks.length,1);
  assert.equal(db.db.prepare('SELECT content FROM reader_comments').get().content,'保留');
  assert.deepEqual(db.db.prepare("SELECT value FROM reader_ops WHERE field='enabled' ORDER BY seq").all().map(r=>r.value),[1,0]);
  assert.deepEqual((await catalogStatus(db)).ids,[id]);
  await assert.rejects(managementAction(env,{field:'enabled',target:id,value:true,operationId:crypto.randomUUID()},{email:'test'}),/use_notion_checkbox/);
});
test('uncertain append is reconciled by reading again and never resending blindly',async()=>{
  await setup();enable();fail='lost';assert.equal((await scan()).errors.length,1);assert.equal(page.properties.留言區狀態.select.name,'建立失敗');
  fail='';await scan();assert.equal(appends,1);assert.equal(state().enabled,1);assert.equal(page.properties.留言區狀態.select.name,'已建立');
});
test('no write on incomplete block listing, changed checkbox or wrong parent',async()=>{
  await setup();enable();fail='read';await scan();assert.equal(appends,0);
  fail='close';await scan();assert.equal(appends,0);assert.equal(state().enabled,0);
  enable();page.parent.data_source_id=crypto.randomUUID();assert.equal((await scan()).errors.length,1);assert.equal(appends,0);
});
test('leases serialize overlapping scans and refuse an embed copied from another book',async()=>{
  await setup();enable();blocks.push({type:'embed',embed:{url:origin+'/reader?book='+crypto.randomUUID()}});
  const result=await Promise.allSettled([scan(),scan()]);
  assert.equal(result.filter(r=>r.reason?.message==='catalog_busy').length,1);
  assert.equal(result.find(r=>r.value)?.value.errors[0].error,'conflicting_embed');assert.equal(appends,0);
});
