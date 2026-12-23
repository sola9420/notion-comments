// Local visual checks only. No sessions, remote data or writes.
import {renderAdmin} from '../src/reader-ui.mjs';
import {homeId} from '../src/home-board.mjs';
import {createServer} from 'node:http';
import {writeFileSync} from 'node:fs';

function demo(home,notion){
  const location=new URL('https://preview.invalid/reader/admin'+(notion?'?surface=notion&comment=adce2031':''));
  const book='example',now=Date.now();
  const comments=[
    {id:'adce2031',book_id:book,created_at:now-450000,nickname:'小鹿',content:'看完還捨不得闔上書，最喜歡兩個人在書店相遇的那段。',report_count:0},
    {id:'fa617501',book_id:book,parent_id:'adce2031',reply_to_id:'adce2031',owner:true,created_at:now-320000,nickname:'留言板主',content:'我也很喜歡那段！讀完又翻回去看了一次。',report_count:0},
    {id:'bbcdd342',book_id:book,parent_id:'adce2031',reply_to_id:'adce2031',created_at:now-180000,nickname:'小滿',content:'我最喜歡結尾那封信。',report_count:0,deleted:true}
  ];
  const books=[{book_id:home,title:'首頁留言板',enabled:true},{book_id:book,title:'書店的午後',enabled:true}];
  const management={config:{databaseId:book},checked:now,lastCron:now-20000,lastQueue:now-33000,mainBytes:250000,
    lastSync:{finishedAt:now-20000,trigger:'cron',synced:2,unchanged:0,supplemental:0,errors:[]},
    mirrors:comments.map(c=>({comment_id:c.id,desired:1,version:1,mirrored_at:c.created_at+2800,page_id:book,via:'Notion'})),log:[]};
  const fetch=async(path,init)=>{
    const body=JSON.parse(init.body);
    if(path==='/reader/admin/action'&&body.field==='deleted'){
      comments.find(c=>c.id===body.target).deleted=body.value;
      return Response.json({duplicate:false});
    }
    if(path==='/reader/admin/list')return Response.json({management,comments:comments.filter(c=>!!c.deleted===body.trash),trashCount:comments.filter(c=>c.deleted).length,books,paused:false,reports:[],catalog:{database:book,ids:[book],last:{finished:now-30000,added:0,errors:[]}}});
    if(path==='/reader/admin/archive')return Response.json({monitor:{},archives:[]});
    return Response.json({error:'本機示範不會儲存變更。'},{status:400});
  };
  document.addEventListener('click',e=>{
    if(e.target.closest('#views')||['刪除','復原'].includes(e.target.closest('button')?.textContent))return;
    if(e.target.closest('a,button,input[type=checkbox]')){e.preventDefault();e.stopPropagation();}
  },true);
  // CLIENT
}
const page=renderAdmin(true);
const [markup,rest]=page.split('<script>');
const client=rest.split('</script>')[0];
const demoPage=notion=>markup.replace('<head>',`<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'">`)
  +'<script>('+demo.toString().replace('// CLIENT',()=>client)+')('+JSON.stringify(homeId)+','+notion+');</script></body></html>';
const escape=s=>s.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
const preview=`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>留言主控系統預覽｜guestbook</title>
<style>*{box-sizing:border-box}body{background:#faf9f5;color:#393830;text-align:center;font:14px/1.65 system-ui,sans-serif;margin:0;padding:12px}
nav{display:flex;gap:6px;flex-wrap:wrap;justify-content:center}button{border-radius:18px;background:none;color:inherit;border:1px solid #e5e0d1;padding:6px 12px;font:inherit;cursor:pointer}
button[aria-pressed=true]{background:#f9edbd;border-color:#ebdba2}p{font-size:13px;color:#716d60;margin:8px 0 14px}
iframe{display:block;margin:auto;max-width:100%;width:780px;height:calc(100vh - 115px);min-height:380px;border:1px solid #ebe6d8;border-radius:12px}iframe[hidden]{display:none}</style>
<nav><button aria-pressed="true" data-width="780">獨立管理頁</button><button aria-pressed="false" data-width="350">手機</button><button aria-pressed="false" data-width="440">Notion 內嵌</button></nav>
<p>本機示範，可試用刪除與復原。重新整理後會重設，不影響正式留言。</p>
<iframe sandbox="allow-scripts" title="管理頁" srcdoc="${escape(demoPage(false))}"></iframe>
<iframe sandbox="allow-scripts" title="內嵌管理" hidden srcdoc="${escape(demoPage(true))}"></iframe>
<script>const buttons=document.querySelectorAll('button'),frames=document.querySelectorAll('iframe');
for(const b of buttons)b.onclick=()=>{for(const t of buttons)t.setAttribute('aria-pressed',String(t===b));
frames.forEach((f,i)=>{f.hidden=(i===1)!==(b===buttons[2]);f.style.width=b.dataset.width+'px'})}</script></html>`;
writeFileSync(new URL('./留言主控系統預覽.html',import.meta.url),preview);
if(process.argv.includes('--serve')){
  const server=createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end(preview);
  }).listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'));
  setTimeout(()=>server.close(),600000).unref();
}
