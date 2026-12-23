import {archiveTick} from './recovery.mjs';
import {reconcileErased} from './management.mjs';
import {site} from './site.mjs';
import {ownerLogin} from './owner-login.mjs';
import {bindings,confirmStorage} from './release.mjs';
import {isJob,retro,wake} from './backfill.mjs';
import reader from './reader-worker.mjs';
import {renderReader,renderAdmin} from './reader-ui.mjs';
import {adminHeading,adminStyle} from './admin-style.mjs';
import {ownerAuthRoute} from './owner-auth.mjs';
import {authRandom} from './auth-core.mjs';

const pages=new Set(['/reader','/reader/admin','/reader/layout-preview','/p2','/p2/access','/p2/bridge']);
pages.add('/home');
const read=new Set(['/reader/api/list','/reader/api/replies']);
const write=new Set(['/reader/admin/boards','/reader/api/post','/reader/api/report','/reader/api/result','/reader/admin/list','/reader/admin/action','/reader/admin/catalog','/reader/admin/archive','/p2/api/auth/start','/p2/api/auth/approve','/p2/api/auth/finish','/p2/api/auth/logout']);
const reject=status=>Response.json({error:status===503?'temporarily_unavailable':'not_found'},{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
function page(html,kind){
  const nonce=authRandom();
  const notion='https://www.notion.so https://www.notion.com https://app.notion.com';
  const parents=kind==='reader'?[site.additionalOrigin,site.publicOrigin,notion].filter(Boolean).join(' '):notion;
  const cloud=kind==='reader'?' https://challenges.cloudflare.com':'';
  return new Response(html.replace('<script>','<script nonce="'+nonce+'">'),{headers:{
    'Content-Type':'text/html; charset=utf-8','X-Content-Type-Options':'nosniff','Cache-Control':'no-store',
    'Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow',
    'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'"+cloud+"; style-src 'unsafe-inline'; connect-src 'self'"+cloud+"; frame-src "+(cloud||"'none'")+"; frame-ancestors "+parents+"; base-uri 'none'; form-action 'none'"
  }});
}
function signIn(login){
  const button=document.querySelector('button'),message=document.querySelector('p');
  button.onclick=async()=>{
    button.disabled=true;
    try{
      await login(message);
      const params=new URLSearchParams(location.search);
      params.delete('reader');location.replace('/reader/admin?'+params);
    }catch(error){message.textContent=error.message;}
    finally{button.disabled=false;}
  };
}
const login='<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>站主登入</title><style>'+adminStyle+'</style><body class="login">'+adminHeading('留言管理')+'<button class="primary">使用站主帳號登入</button><p role="status"></p><script>('+signIn.toString()+')('+ownerLogin.toString()+');</script></body></html>';
export default {
  async fetch(request,raw,ctx){
    const {origin,pathname:path}=new URL(request.url);
    const get=request.method==='GET',post=request.method==='POST';
    if(!(get&&(pages.has(path)||read.has(path))||post&&write.has(path)))return reject(404);
    try{
      const env=bindings(raw);
      if(origin!==env.release.origin)return reject(404);
      if(post&&(request.headers.get('Origin')!==origin||request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!=='application/json'))return reject(403);
      if(path==='/reader')return page(renderReader(env.TURNSTILE_SITEKEY,true),'reader');
      if(path==='/home')return env.lite||env.HOME_NOTION_TOKEN?page(renderReader(env.TURNSTILE_SITEKEY,true,true),'reader'):reject(404);
      if(path==='/reader/admin')return page(renderAdmin(true),'admin');
      if(path==='/p2')return page(login,'admin');
      if(path==='/reader/layout-preview')return page('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>留言框</title><p>正在準備留言區，請稍後重新載入。</p></html>','reader');
      await confirmStorage(env,false);
      if(path==='/reader/admin/archive'||path==='/reader/admin/action'){
        try{await confirmStorage(env);}catch{env.READER_BACKUP=undefined;}
      }
      if(path.startsWith('/p2/'))return await ownerAuthRoute(request,env)||reject(404);
      return await reader.fetch(request,env,ctx);
    }catch{return reject(503);}
  },
  async scheduled(controller,raw,ctx){
    const env=bindings(raw);
    await confirmStorage(env,false);
    try{await confirmStorage(env);}catch{env.READER_BACKUP=undefined;}
    if(env.lite){await archiveTick(env,null);if(env.READER_BACKUP)await reconcileErased(env);return;}
    if(env.newBooksFrom)ctx.waitUntil(wake(env).catch(()=>console.error('retro wake failed')));
    return reader.scheduled(controller,env,ctx);
  },
  async queue(batch,raw,ctx){
    const env=bindings(raw);await confirmStorage(env,false);
    if(env.lite)return;
    if(batch.messages.some(isJob))await retro(env);
    return reader.queue(batch,env,ctx);
  }
};
