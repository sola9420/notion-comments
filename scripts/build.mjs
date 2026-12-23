import {build} from 'esbuild';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {D1} from '../tests/local-db.mjs';
import {readerUuid} from '../src/reader-core.mjs';

export const json=path=>JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
export const save=(path,data,flag='w')=>writeFileSync(path,JSON.stringify(data,null,2)+'\n',{flag,mode:0o600});
const ids=['BOOK_DATABASE','BOOK_SOURCE','ADMIN_DATABASE','ADMIN_SOURCE','ADMIN_PARENT','LAYOUT_PAGE','LAYOUT_PARENT','PILOT_BOOK'];
export const proTemplate=Object.fromEntries([...ids,'NEW_BOOKS_FROM'].map(k=>[k,'']));
export const requiredSecrets=mode=>mode==='lite'?['TURNSTILE_SECRET']:['TURNSTILE_SECRET','NOTION_TOKEN','HOME_NOTION_TOKEN'];
function assert(value,key){if(!value)throw Error('請檢查設定 '+key);}
export function settings(c,demo=false){
  const pro=c.mode==='pro';
  assert(pro||c.mode==='lite','mode');
  assert(c&&typeof c==='object','config.json');
  const keys=[...Object.keys(json('config.example.json')),'homeId',...(pro?['sender',...Object.keys(proTemplate)]:[])];
  assert(Object.keys(c).every(k=>keys.includes(k))&&Object.values(c).every(v=>typeof v==='string'),'config.json 欄位');
  assert(/^[a-z][a-z0-9-]{2,40}$/.test(c.worker),'worker');
  const site={};
  for(const key of ['origin','publicOrigin','additionalOrigin','issuer']){
    const value=c[key];
    if(key!=='additionalOrigin'||value){
      assert(/^https:\/\/(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(value)&&new URL(value).origin===value,key);
      assert(demo||!/(?:[./]example\.com|\/your-site\.notion\.site|\/your-team\.cloudflareaccess\.com)$/.test(value),key);
    }
    site[key]=value||'';
  }
  assert(site.origin!==site.publicOrigin&&/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(site.issuer),'issuer / origin');
  const mail=/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
  assert(mail.test(c.ownerEmail)&&(demo||!c.ownerEmail.endsWith('@example.com')),'ownerEmail');
  site.ownerEmail=c.ownerEmail;
  if(c.sender)assert(mail.test(c.sender),'sender');
  site.sender=c.sender||'';
  for(const [key,limit] of Object.entries({ownerName:30,title:60,subtitle:120,chatTitle:60})){
    const s=c[key];
    assert(s?.trim()&&Array.from(s).length<=limit&&!/[<>&"'\\$\x00-\x1f\u0060\u2028\u2029]/u.test(s),key);
    site[key]=s;
  }
  assert(/[\p{L}\p{N}]/u.test(c.ownerName)&&c.ownerName!=='匿名讀者','ownerName');
  for(const k of ['accent','button','background']){
    assert(/^#[a-f0-9]{6}$/i.test(c[k]),k);
    site[k]=c[k];
  }
  site.homeId=demo?'11111111-2222-4333-8444-555555555555':c.homeId;
  assert(readerUuid(site.homeId)&&site.homeId===site.homeId.toLowerCase()&&(!pro||site.homeId!==c.LAYOUT_PARENT),'homeId');
  for(const k of ['mainDatabaseId','backupDatabaseId'])assert(c[k]===''||readerUuid(c[k]),k);
  assert(!c.mainDatabaseId||c.mainDatabaseId!==c.backupDatabaseId,'D1');
  assert(demo||(/^[a-f0-9]{64}$/.test(c.audience)&&/^[\w-]{18,128}$/.test(c.turnstileSiteKey)&&!c.turnstileSiteKey.startsWith('replace-')),'audience / turnstileSiteKey');
  const vars={RELEASE_MODE:c.mode,PUBLIC_ORIGIN:c.origin,ACCESS_AUD:demo?'a'.repeat(64):c.audience,TURNSTILE_SITEKEY:demo?'offline-build-fixture':c.turnstileSiteKey};
  if(pro){
    for(const k of ids){assert(readerUuid(c[k]),k);vars[k]=c[k];}
    if(c.NEW_BOOKS_FROM){
      assert(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(c.NEW_BOOKS_FROM)&&new Date(c.NEW_BOOKS_FROM).toISOString()===c.NEW_BOOKS_FROM,'NEW_BOOKS_FROM');
      vars.NEW_BOOKS_FROM=c.NEW_BOOKS_FROM;
    }
    if(site.sender)Object.assign(vars,{READER_FROM:site.sender,READER_TO:site.ownerEmail});
  }
  const queue=c.worker+'-sync';
  const config={name:c.worker,main:'runtime/worker.mjs',no_bundle:true,compatibility_date:'2026-01-01',workers_dev:false,preview_urls:false,
    routes:[{pattern:new URL(site.origin).hostname,custom_domain:true}],vars,
    d1_databases:['main','backup'].map((role,i)=>({binding:i?'READER_BACKUP':'COMMENTS_DB',database_name:c.worker+'-'+role,database_id:c[role+'DatabaseId']||'00000000-0000-4000-8000-00000000000'+i})),
    triggers:{crons:[pro?'* * * * *':'17 3 * * *']}};
  if(pro)config.queues={producers:[{binding:'READER_POLL',queue}],consumers:[{queue,max_batch_size:1,max_retries:3}]};
  if(site.sender)config.send_email=[{name:'READER_MAIL',destination_address:site.ownerEmail}];
  return {site,config};
}

// Serialize only a brand-new, in-memory installation. Never read a user's remote DB.
function schema({db}){
  const quote=v=>v===null?'NULL':typeof v==='number'?String(v):"'"+v.replaceAll("'","''")+"'";
  const lines=[];
  for(const {type,name,sql} of db.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY name='release_scope' DESC,type DESC,name").all()){
    lines.push(sql+';');
    if(type==='table')for(const row of db.prepare('SELECT * FROM '+name).all())
      lines.push('INSERT INTO '+name+' VALUES('+Object.values(row).map(quote).join(',')+');');
  }
  const result=lines.join('\n')+'\n';
  const check=new D1();
  check.db.exec(result);
  check.db.close();
  db.close();
  return result;
}
export async function compile(c,demo=false,dir="dist"){
  const {site,config}=settings(c,demo);
  mkdirSync(dir+'/runtime',{recursive:true});
  const plugin={name:'site',setup(b){b.onLoad({filter:/[\\/]site\.mjs$/},()=>({contents:'export const site='+JSON.stringify(site),loader:'js'}));}};
  for(const entry of ['prepare','worker']){
    await build({entryPoints:['src/'+entry+'.mjs'],bundle:true,platform:'browser',format:'esm',target:'es2022',charset:'utf8',outfile:entry==='worker'?dir+'/runtime/worker.mjs':dir+'/prepare.mjs',plugins:[plugin]});
  }
  const {prepareEmpty}=await import(pathToFileURL(dir+'/prepare.mjs').href+'?'+crypto.randomUUID());
  const main=new D1(),backup=new D1();
  await prepareEmpty({...config.vars,COMMENTS_DB:main,READER_BACKUP:backup,READER_POLL:{send(){}},READER_MAIL:{send(){}},
    ...Object.fromEntries(requiredSecrets(c.mode).map(k=>[k,crypto.randomUUID()]))});
  for(const [role,db] of Object.entries({main,backup}))writeFileSync(dir+'/'+role+'.sql',schema(db),{mode:0o600});
  save(dir+'/wrangler.json',config);
  return {site,config};
}
