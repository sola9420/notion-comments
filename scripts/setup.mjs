import {existsSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {compile,json,save,requiredSecrets,proTemplate} from './build.mjs';
import {readerUuid} from '../src/reader-core.mjs';

const [command,...args]=process.argv.slice(2);
const path='config.json',secretsPath='.local/secrets.json',wrangler='dist/wrangler.json';
function run(args,capture=false){
  const r=spawnSync(process.execPath,['node_modules/wrangler/bin/wrangler.js',...args],{
    stdio:capture?['inherit','pipe','inherit']:'inherit',encoding:'utf8',
    env:{...process.env,WRANGLER_SEND_METRICS:'false',NO_COLOR:'1'}});
  if(r.status!==0)throw Error('Wrangler 執行失敗，請確認帳號和資源狀態後再試。');
  return r.stdout;
}
function initialize(){
  if(existsSync(path)||existsSync(secretsPath))throw Error('設定或金鑰檔已存在，保留原檔。');
  const c=json('config.example.json');
  if(args.includes('--pro'))Object.assign(c,{mode:'pro',homeId:'',sender:'',...proTemplate});
  else c.homeId=crypto.randomUUID();
  mkdirSync('.local',{recursive:true,mode:0o700});
  save(secretsPath,Object.fromEntries(requiredSecrets(c.mode).map(k=>[k,''])),'wx');
  save(path,c,'wx');
  console.log('請填寫 config.json，並自行在 .local/secrets.json 輸入密鑰。請勿將內容貼到聊天視窗。');
}
function validateSecrets(c){
  const required=requiredSecrets(c.mode);
  let secrets;
  try{secrets=json(secretsPath);}catch{throw Error('請確認 .local/secrets.json 存在且格式正確。');}
  if(!secrets||Object.keys(secrets).length!==required.length)throw Error('請檢查金鑰欄位。');
  for(const k of required){
    const value=secrets[k];
    if(typeof value!=='string'||!/^[a-zA-Z0-9_-]{20,256}$/.test(value)||/^\dx0{8}/i.test(value)||value===c.turnstileSiteKey||
      k==='TURNSTILE_SECRET'&&value.length>128)throw Error('請檢查 '+k);
  }
}
async function provision(c,config){
  for(const [i,binding] of config.d1_databases.entries()){
    const role=i?'backup':'main',key=role+'DatabaseId';
    if(c[key]){console.log('保留已有的資料庫 '+binding.database_name);continue;}
    const output=run(['d1','create',binding.database_name,'--no-update-config'],true);
    const matches=new Set(output.match(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi));
    if(matches.size!==1||!readerUuid([...matches][0]))throw Error('無法確認新資料庫 ID，請至 Cloudflare 檢查 '+binding.database_name);
    c[key]=binding.database_id=[...matches][0];
    save(path,c);
    save(wrangler,config);
    run(['d1','execute',binding.database_name,'--remote','--file','dist/'+role+'.sql','--yes','--config',wrangler]);
  }
  if(config.queues)console.log('進階版請另建專用 Queue '+config.queues.producers[0].queue);
}
async function check(site){
  const get=p=>fetch(site.origin+p,{redirect:'manual',signal:AbortSignal.timeout(15000)});
  const access=await get('/p2/access');
  const redirect=access.headers.get('location');
  if(![302,303,307,308].includes(access.status)||!redirect||new URL(redirect,site.origin).origin!==site.issuer)
    throw Error('請確認 Access 只保護 /p2/access 並導向指定團隊。');
  for(const p of ['/reader/admin','/home','/reader/api/list?book='+site.homeId]){
    const response=await get(p);
    if(!response.ok||(p.includes('/api/')?!Array.isArray((await response.json()).items):!(await response.text()).includes('<script nonce=')))
      throw Error('請檢查 '+p.split('?')[0]+'，HTTP '+response.status);
  }
  console.log('首頁讀取及登入轉址檢查通過。請再登入測試投稿、隱藏、刪除和還原。');
  console.log(site.origin+'/home',site.origin+'/reader/admin');
}
async function main(){
  if(command==='init')return initialize();
  const demo=!existsSync(path);
  if(demo&&command!=='build')throw Error('請先執行 npm run init');
  const c=json(demo?'config.example.json':path);
  const {site,config}=await compile(c,demo);
  if(command==='build'){
    console.log(demo?'離線示範建置完成，禁止部署。':'建置完成。');
    return;
  }
  if(command==='check')return check(site);
  if(!['provision','deploy'].includes(command)||args[0]!=='--confirm'||args[1]!==c.worker)
    throw Error('請確認目標帳號、專用 Worker 名稱及網域，並在指令後加上 -- --confirm '+c.worker);
  validateSecrets(c);
  if(command==='provision')return provision(c,config);
  if(!c.mainDatabaseId||!c.backupDatabaseId)throw Error('請先完成 npm run provision');
  for(const binding of config.d1_databases){
    const result=JSON.parse(run(['d1','execute',binding.binding,'--remote','--json','--command',
      'SELECT role,scope FROM release_scope','--config',wrangler],true));
    const marker=result[0]?.results?.[0];
    const role=binding.binding==='COMMENTS_DB'?'comments':'backup';
    const scope=JSON.parse(marker?.scope||'{}');
    if(marker?.role!==role||scope.origin!==site.origin||scope.home!==site.homeId||scope.audience!==c.audience||
       (scope.mode||'pro')!==c.mode||c.mode==='pro'&&(
        scope.publicOrigin!==site.publicOrigin||scope.source!==c.BOOK_SOURCE||scope.database!==c.BOOK_DATABASE||
        scope.managementSource!==c.ADMIN_SOURCE||scope.managementDatabase!==c.ADMIN_DATABASE||
        scope.managementParent!==c.ADMIN_PARENT||scope.template!==c.LAYOUT_PAGE||
        scope.templateParent!==c.LAYOUT_PARENT||scope.pilot!==c.PILOT_BOOK))
      throw Error('資料庫與設定不符，停止部署。');
  }
  run(['deploy','--config',wrangler,'--no-bundle','--secrets-file',secretsPath]);
}
main().catch(e=>{console.error(e instanceof SyntaxError?'JSON 格式有誤，請在本機檢查。':e.message);process.exitCode=1;});
