import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {compile,json} from './build.mjs';

const dir='build/smoke';
const {site,config}=await compile(json('config.example.json'),true,dir);
const mf=new Miniflare(convertV4MiniflareOptions({cf:false,modules:true,scriptPath:dir+'/runtime/worker.mjs',
  compatibilityDate:config.compatibility_date,bindings:{...config.vars,TURNSTILE_SECRET:crypto.randomUUID()},
  d1Databases:{COMMENTS_DB:crypto.randomUUID(),READER_BACKUP:crypto.randomUUID()}}));
try{
  for(const [key,name] of [['COMMENTS_DB','main'],['READER_BACKUP','backup']]){
    const db=await mf.getD1Database(key);
    for(const sql of readFileSync(dir+'/'+name+'.sql','utf8').trim().split('\n'))await db.prepare(sql).run();
  }
  for(const path of ['/home','/reader/admin','/reader?book='+site.homeId]){
    const response=await mf.dispatchFetch(site.origin+path);
    assert.equal(response.status,200);
    assert.ok(response.headers.get('content-security-policy').includes(site.publicOrigin)||path==='/reader/admin');
    assert.ok((await response.text()).includes('<script nonce='));
  }
  const res=await mf.dispatchFetch(site.origin+'/reader/api/list?book='+site.homeId);
  assert.equal(res.status,200);
  assert.deepEqual((await res.json()).items,[]);
  const denied=await mf.dispatchFetch(site.origin+'/reader/admin/list',{method:'POST',headers:{origin:site.origin,'content-type':'application/json'},body:'{}'});
  assert.equal(denied.status,401);
  const worker=await mf.getWorker();
  await worker.scheduled({cron:'17 3 * * *'});
  const backup=await mf.getD1Database('READER_BACKUP');
  assert.equal((await backup.prepare('SELECT COUNT(*) n FROM daily').first()).n,1);
  console.log('Worker 本機驗收通過，包含 D1 初始化、首頁、文章、管理拒絕、清單和排程備份。');
}finally{await mf.dispose();}
