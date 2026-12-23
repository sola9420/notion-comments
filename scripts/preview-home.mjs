// Offline, in-memory demo. Does not contact Notion or Cloudflare.
import {renderReader} from '../src/reader-ui.mjs';
import {writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
function demo(){
  const location=new URL('https://preview.invalid/reader?book=11111111-2222-4333-8444-555555555555');
  const notes=new Map(),localStorage={getItem:k=>notes.get(k),setItem:(k,v)=>notes.set(k,v),removeItem:k=>notes.delete(k)};
  let ownerMode=false;
  const demoLogin=async()=>{ownerMode=true;};
  const comment=(nickname,content,mins,extra={})=>({id:crypto.randomUUID(),nickname,content,
    createdAt:Date.now()-mins*60000,replies:[],replyCount:0,...extra});
  const items=[
    comment('小鹿','剛看完一本好喜歡的書，還捨不得翻開下一本。🌱',4),
    comment('匿名讀者','想找輕鬆一點的日常文，有推薦的嗎？',12,{replyCount:1,replies:[comment('留言板主','可以先逛逛「輕鬆」標籤，裡面有幾本很可愛！',8,{owner:true,replyToName:'匿名讀者'})]}),
    comment('小滿','這個結局我好喜歡！',25,{spoiler:true}),
    comment('青青','午安！大家最近都在看什麼？',33)
  ];
  const fetch=async(url,o)=>{
    const b=o?.body&&JSON.parse(o.body);
    if(url==='/p2/api/auth/logout'){ownerMode=false;return Response.json({loggedOut:true});}
    if(url.pathname==='/reader/api/list')return Response.json({canPost:true,items,ownerMode});
    if(url.pathname==='/reader/api/report')return Response.json({accepted:true});
    if(url.pathname!=='/reader/api/post')throw Error('offline');
    const note=comment(b.asOwner&&ownerMode?'留言板主':b.nickname.trim()||'匿名讀者',b.content,0,{spoiler:b.spoiler,id:b.postId,owner:b.asOwner&&ownerMode});
    if(b.replyToId){
      const root=items.find(c=>c.id===b.replyToId||c.replies.some(r=>r.id===b.replyToId));
      note.replyToName=[root,...root.replies].find(r=>r.id===b.replyToId).nickname;
      root.replies.push(note);root.replyCount++;
    }else items.unshift(note);
    return Response.json({accepted:true,id:note.id});
  };
  const demoLoader=(win,doc,ready,state)=>{
    const tokens=new Map();
    win.turnstile={render:(e,o)=>{tokens.set(e,o.callback);o.callback('preview');return e;},
      reset:e=>tokens.get(e)?.('preview'),remove:e=>tokens.delete(e)};
    queueMicrotask(()=>{ready();state('ready');});
    return {retry(){}};
  };
  // CLIENT
}
const novel=process.argv.includes('--novel');
const title=novel?'文章心得留言板預覽':'首頁留言板預覽';
const sizes=novel?[[704,880,'桌面'],[350,750,'手機'],[260,650,'窄欄']]:[[232,520,'首頁側欄'],[350,660,'手機'],[650,510,'寬欄']];
const reader=renderReader('preview',novel,!novel);
const [markup,script]=reader.split('<script>');
const start=script.split('</script>')[0];
const loader=start.indexOf('function readerVerificationLoader('),end=start.indexOf('function readerNeedsPause(',loader);
if(loader<0||end<0)throw Error('Preview format changed');
const auth=start.indexOf('async function ownerLogin(',end);
if(auth<0)throw Error('Login format changed');
const client=start.slice(0,loader)+'demoLoader,'+start.slice(end,auth)+'demoLogin,"留言板主");';
const html=markup.replace('<head>',`<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'">`)
  .replace('<body>',`<body><div style="padding:6px 4px 0;text-align:center;color:var(--muted);font-size:11px">本機預覽 · 留言不會公開</div>`)
  +'<script>('+demo.toString().replace('// CLIENT',()=>client)+')();</script></body></html>';
const preview=`<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}｜guestbook</title>
<style>
:root{color-scheme:light;font:15px/1.6 system-ui,sans-serif;color:#393830;background:#faf9f5}
*{box-sizing:border-box}body{margin:0 auto;padding:24px 10px 32px;max-width:800px;text-align:center}
h1{font-size:21px;margin:0 0 5px}p{margin:0 0 15px;font-size:13px}nav{display:flex;gap:6px;flex-wrap:wrap;justify-content:center;margin-bottom:16px}
button{font:inherit;font-size:13px;border:1px solid #e5e0d1;border-radius:18px;padding:6px 12px;cursor:pointer;background:none;color:inherit}
button[aria-pressed=true]{color:#483b1a;background:#f9edbd;border-color:#ebdba2}
iframe{display:block;width:${sizes[0][0]}px;height:${sizes[0][1]}px;max-width:100%;border:0;margin:0 auto;box-shadow:0 8px 30px #5431130a;border-radius:12px}
</style><h1>${title}</h1><p>點選不同寬度，試試看留言和回覆。關閉預覽後，示範內容就會清除。</p>
<nav aria-label="調整預覽尺寸">${sizes.map(([w,h,label],i)=>`<button aria-pressed="${i===0}" data-size="${w},${h}">${label}</button>`).join('')}</nav>
<iframe title="${title}" sandbox="allow-scripts allow-forms" srcdoc="${html.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;')}"></iframe>
<script>const panel=document.querySelector('iframe'),controls=document.querySelectorAll('button');
for(const b of controls)b.onclick=()=>{const [w,h]=b.dataset.size.split(',');panel.style.width=w+'px';panel.style.height=h+'px';
for(const other of controls)other.setAttribute('aria-pressed',String(b===other));};</script></html>`;
writeFileSync(new URL('./'+title+'.html',import.meta.url),preview);
if(process.argv.includes('--serve')){
  const frames=novel?[[350,750],[704,880],[260,650],[180,430]]:[[232,520],[350,660],[180,430],[650,510]];
  const pages=new Map([['/preview',preview],['/chat',html]]);
  const page='<meta charset=utf-8><style>body{display:flex;align-items:flex-start;gap:14px;flex-wrap:wrap;background:#eee}iframe{border:none}</style>'+frames.flatMap(([w,h])=>[...pages.keys()].filter(path=>path!=='/preview').map(path=>'<iframe width="'+w+'" height="'+h+'" src="'+path+'"></iframe>')).join('');
  pages.set('/',page);
  const server=createServer((req,res)=>{
    if(!pages.has(req.url)){res.writeHead(404);res.end();return;}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end(pages.get(req.url));
  }).listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'));
  setTimeout(()=>server.close(),600000).unref();
}
