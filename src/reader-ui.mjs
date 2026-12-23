import {site} from './site.mjs';
import {readerTestSitekey} from './reader-core.mjs';
import {adminHeading,adminStyle} from './admin-style.mjs';
import {homeHeader,homeStyle,homeId,novelStyle,ownerTools,ownerLabel} from './home-board.mjs';
import {ownerLogin} from './owner-login.mjs';
import {readerVerificationLoader} from './verification-loader.mjs';

export function readerNeedsPause(error){
  return !error.status || error.status>=500 || ['page_unpublished','publication_unknown','unknown_book','database_unavailable'].includes(error.code);
}
function readerClient(sitekey,verificationLoader,needsPause,home,login,ownerName) {
  const $=selector=>document.querySelector(selector);
  const stream=home&&$('#stream');
  let follow=true;
  const book=home||new URL(location.href).searchParams.get('book')||'';
  const guestKey='guestbook-reader:'+book.replaceAll('-','').toLowerCase();
  let storageKey=guestKey,ownerMode=false,expired=false,signing=false;
  let browserIdentity,persistent=true,pending=null,busy=false,canPost=false,roots=[],cursor=null,token='',widget=null,reportWidget=null,reportToken='',reportTarget=null;
  const expanded=new Set();let loadVersion=0,retryTimer=null,retried=false;
  const segmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter('zh-Hant',{granularity:'grapheme'}):null;
  const length=text=>segmenter?[...segmenter.segment(text)].length:[...text].length;
  const random=()=>btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  const messages={page_unpublished:'此頁目前未公開，留言暫停顯示。',publication_unknown:'暫時無法確認此頁公開狀態，請稍後重新載入。',unknown_book:'找不到這篇文章的留言區。',verification_required:'請完成「我不是機器人」驗證。',verification_failed:'驗證未通過，請重新驗證後送出。',reserved_nickname:'此暱稱保留給站主使用，請換一個暱稱。',wait_30_seconds:'每次留言需間隔 30 秒，請稍後再試。',ip_rate_limit:'目前投稿較頻繁，請稍後再試。',blocked:'目前暫時無法投稿。你仍可閱讀及檢舉留言。',book_closed:'這篇文章目前暫停接受新留言。',site_paused:'留言投稿暫停中，舊留言仍可閱讀。',posting_paused:'目前暫停接受投稿，草稿已保留。',invalid_length_or_text:'請確認留言不超過 1,000 字、暱稱不超過 30 字，且內容不是空白。',report_rate_limit:'檢舉較頻繁，請稍後再試。',invalid_report:'請選擇檢舉原因，補充說明最多 500 字。',invalid_reply_target:'找不到回覆對象，請重新選擇。',request_id_conflict:'無法確認這次投稿，請保留草稿並重新載入。'};
  messages.publication_interrupted=messages.publication_unknown;
  messages.owner_expired='站主登入已逾時，請重新登入。草稿已保留。';
  messages.read_interrupted='留言連線中斷，請稍後重新載入。';
  messages.temporarily_unavailable='留言服務暫時無法使用，請稍後重新載入。';
  const message=error=>messages[error.code]||'連線暫時無法完成，草稿已保留，請稍後重試。';
  const element=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
  const draft=()=>({nickname:ownerMode?'':$('#nickname').value,content:$('#content').value,spoiler:$('#spoiler').checked,replyToId:$('#reply-target').value||null,replyName:$('#reply-name').textContent});
  const save=()=>{try{if(persistent)localStorage.setItem(storageKey+':draft',JSON.stringify(draft()));}catch{persistent=false;$('#storage-note').textContent='瀏覽器無法保存草稿，請暫時保留此頁。';}};
  const savePending=()=>{try{if(persistent){if(pending)localStorage.setItem(storageKey+':pending',JSON.stringify(pending));else localStorage.removeItem(storageKey+':pending');}}catch{}$('#check-pending').hidden=!pending;};
  function updateCount(){const n=length($('#content').value),name=length($('#nickname').value);$('#content-count').textContent=n+' / 1,000 字';$('#nickname-count').textContent=home&&name<25?'':name+' / 30 字';$('#send').disabled=busy || signing || expired || !canPost || !$('#content').value.trim() || n>1000 || (!ownerMode&&name>30);$('#clear-draft').disabled=busy;$('#owner-login').disabled=busy||signing;$('#check-pending').disabled=expired||signing||busy;}
  try {
    browserIdentity=localStorage.getItem('guestbook-reader-identity');
    if(!/^[A-Za-z0-9_-]{43}$/.test(browserIdentity||'')){browserIdentity=random();localStorage.setItem('guestbook-reader-identity',browserIdentity);}
  }catch{browserIdentity=random();persistent=false;$('#storage-note').textContent='此瀏覽器無法保存草稿；重新整理後可能需要重新輸入。';}
  function restoreDraft(){
    let previous={};pending=null;
    try{
      previous=JSON.parse(localStorage.getItem(storageKey+':draft')||'null')||{};
      pending=JSON.parse(localStorage.getItem(storageKey+':pending')||'null');
      if(pending&&(!pending.body||!!pending.body.asOwner!==ownerMode))pending=null;
    }catch{}
    $('#nickname').value=previous.nickname||'';$('#content').value=previous.content||'';$('#spoiler').checked=Boolean(previous.spoiler);$('#reply-target').value=previous.replyToId||'';$('#reply-name').textContent=previous.replyName||'';$('#reply-banner').hidden=!previous.replyToId;
    $('#check-pending').hidden=!pending;
  }
  restoreDraft();updateCount();
  function identity(active,logout=false){
    // Keep the owner draft and its retry ID separate, even if the cookie expires.
    if(active!==ownerMode&&(active||logout)){
      ownerMode=active;
      storageKey=guestKey+(active?':owner':'');
      restoreDraft();
      $('#notice').textContent='';
    }
    expired=ownerMode&&!active;
    $('#owner-login').hidden=false;
    $('#owner-login').textContent=expired?'重新登入':active?'站主登出':'站主登入';
    $('#owner-leave').hidden=!expired;
    if(active)$('#owner-fallback').hidden=true;
    $('#owner-label').hidden=!ownerMode;
    $('#owner-state').textContent=expired?'請重新登入':'';
    $('#guest-fields').hidden=ownerMode;
    $('#nickname').disabled=ownerMode;
    $('#verification').hidden=$('#verification-status').hidden=ownerMode;
    if(ownerMode){
      $('#retry-verification').hidden=true;
      if(widget!==null)window.turnstile.remove(widget);
      widget=null;token='';
    }
    updateCount();
  }
  $('#owner-leave').onclick=async()=>{
    if(!expired||busy||signing)return;
    setPosting(false);identity(false,true);await load();
  };
  $('#owner-login').onclick=async()=>{
    if(signing||busy)return;
    signing=true;loadVersion++;updateCount();
    const notice=$('#notice'),logout=ownerMode&&!expired;
    $('#owner-fallback').hidden=true;
    try{
      if(logout){
        const res=await fetch('/p2/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
        if(!res.ok||!(await res.json()).loggedOut)throw Error();
        setPosting(false);identity(false,true);
      }else await login(notice);
      if(await load()){
        if(logout)notice.textContent=ownerMode?'登出未完成，請重試。':'已登出站主帳號。';
        else if(!ownerMode||expired)throw Error('此瀏覽器未保留登入，請在新分頁登入。');
        else notice.textContent='已登入，將以「'+ownerName+'」發言。';
      }
    }catch(error){
      notice.textContent=logout?'登出未完成，請重試。':error.message||'登入未完成。';
      if(!logout){
        $('#owner-fallback').href=home?'/home':'/reader?book='+encodeURIComponent(book);
        $('#owner-fallback').hidden=false;
      }
    }finally{signing=false;updateCount();}
  };
  async function api(action,body,parameters={}) {
    const url=new URL('/reader/api/'+action,location.origin);
    if(!body){url.searchParams.set('book',book);for(const [key,value] of Object.entries(parameters))url.searchParams.set(key,value);}
    let response,data;
    for(let attempt=0;attempt<6;attempt++){
      response=null;
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),body?22000:12000);
      try{
        response=await fetch(url,{method:body?'POST':'GET',cache:'no-store',signal:controller.signal,headers:{'X-Reader-Identity':browserIdentity,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify({...body,book}):undefined});
        data=await response.json();
      }catch(error){
        if(!body&&(!response||controller.signal.aborted))throw Object.assign(new Error('read_interrupted'),{code:'read_interrupted'});
        throw error;
      }finally{clearTimeout(timer);}
      if(response.status!==423)break;await new Promise(resolve=>setTimeout(resolve,400));
    }
    if(!data||typeof data!=='object'||(!response.ok&&!data.error))throw Error('invalid_response');
    if(!response.ok){if(data.error==='owner_expired')identity(false);const error=new Error(data.error);error.code=data.error;error.status=response.status;throw error;}
    if((action==='list'&&typeof data.canPost!=='boolean')||(!body&&!Array.isArray(data.items)))throw Error('invalid_response');
    return data;
  }
  function unavailable(error,reading=false) {
    if(reading || needsPause(error)){
      loadVersion++;roots=[];cursor=null;expanded.clear();$('#comments').replaceChildren();$('#more').hidden=true;setPosting(false);
      if($('#report-dialog').open)$('#report-dialog').close();
      $('#reply-banner').hidden=true;
      $('#availability').textContent=messages[error.code]||messages.temporarily_unavailable;updateCount();
    }
  }
  function replyTo(row){$('#reply-target').value=row.id;$('#reply-name').textContent=row.deleted?'已移除的留言':row.nickname;$('#reply-banner').hidden=false;$('#content').focus();save();}
  function spoilerWrap(node,key,label){const box=element('details',undefined,'spoiler');box.open=expanded.has(key);box.append(element('summary',label),node);box.addEventListener('toggle',()=>box.open?expanded.add(key):expanded.delete(key));return box;}
  function renderComment(row,isReply=false){
    const article=element('article',undefined,isReply?'comment reply':'comment');article.id='comment-'+row.id;
    const meta=element('header',undefined,'meta');meta.append(element('strong',row.nickname));
    if(row.owner)meta.append(element('span','站主','owner'));
    if(row.identity)meta.append(element('span','#'+row.identity,'identity'));
    const format=home?{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}:{dateStyle:'medium',timeStyle:'short'};
    const time=element('time',new Intl.DateTimeFormat('zh-TW',{...format,timeZone:'Asia/Taipei'}).format(new Date(row.createdAt)));time.dateTime=new Date(row.createdAt).toISOString();meta.append(time);
    if(row.edited)meta.append(element('span','已編輯'));
    article.append(meta);
    if(row.replyToName)article.append(element('p','回覆 '+row.replyToName,'reply-to'));
    article.append(element('p',row.content,'content'+(row.deleted?' removed':'')));
    const actions=element('div',undefined,'actions');const reply=element('button','回覆');reply.type='button';reply.disabled=!canPost;reply.onclick=()=>replyTo(row);actions.append(reply);
    if(!row.deleted){const report=element('button','檢舉');report.type='button';report.onclick=()=>openReport(row);actions.append(report);}
    article.append(actions);
    return isReply && row.spoiler?spoilerWrap(article,row.id,'含劇透｜點擊展開回覆'):article;
  }
  function render(prepend=false){
    const gap=stream&&stream.scrollHeight-stream.scrollTop-stream.clientHeight;
    const top=stream&&stream.scrollTop;
    $('#comments').replaceChildren();
    if(!roots.length)$('#comments').append(element('p',canPost?(home?'還沒有人留言，來打個招呼吧！':'還沒有留言，歡迎分享你的想法。'):'目前還沒有留言。','empty'));
    for(const root of home?[...roots].reverse():roots){
      const thread=element('section',undefined,'thread');thread.append(renderComment(root));
      const replies=element('div',undefined,'replies');for(const row of root.replies)replies.append(renderComment(row,true));thread.append(replies);
      if(root.replies.length<root.replyCount){
        const more=element('button','載入更多回覆（'+root.replies.length+' / '+root.replyCount+'）','more');more.type='button';
        more.onclick=async()=>{
          more.disabled=true;
          try{
            const result=await api('replies',null,{root:root.id,cursor:root.replies.at(-1)?.sequence||0});
            // Refresh replaces thread objects, even if their IDs are the same.
            if(!roots.includes(root))return;
            const seen=new Set(root.replies.map(item=>item.id));
            root.replies.push(...result.items.filter(item=>!seen.has(item.id)));
            if(!result.hasMore)root.replyCount=root.replies.length;
            render();
          }catch(error){
            if(roots.includes(root))unavailable(error,true);
          }finally{more.disabled=false;}
        };
        thread.append(more);
      }
      $('#comments').append(root.spoiler?spoilerWrap(thread,root.id,'含劇透｜點擊展開整串討論'):thread);
    }
    $('#more').hidden=!cursor;
    if(stream){
      if(prepend)stream.scrollTop=stream.scrollHeight-stream.clientHeight-gap;
      else stream.scrollTop=follow||gap<12?stream.scrollHeight:top;
      follow=false;
    }
  }
  async function load(append=false,background=false){
    clearTimeout(retryTimer);retryTimer=null;
    const version=++loadVersion;
    try {
      const result=await api('list',null,append && cursor?{cursor}:{});
      if(version!==loadVersion)return false;
      identity(result.ownerMode===true);
      setPosting(result.canPost);
      if(home)$('#availability').className=result.canPost?'availability open':'availability';
      $('#reply-banner').hidden=!$('#reply-target').value;
      $('#availability').textContent=result.closedReason==='blocked'?'你目前暫時無法投稿，仍可閱讀及檢舉。':result.closedReason==='site_paused'?'暫停投稿中，舊留言仍可閱讀。':result.closedReason==='book_closed'?'這篇文章已暫停接受新留言，舊留言仍可閱讀。':expired?messages.owner_expired:ownerMode?'':'不需登入或 Email，通過驗證後立即公開。';
      // Keep the older pages in place only after rechecking publication and
      // re-reading each visible page. Never retain stale moderated text.
      if(home&&background&&roots.length>10&&stream.scrollHeight-stream.scrollTop-stream.clientHeight>12){
        while(result.nextCursor&&result.items.length<Math.min(roots.length,50)){
          const next=await api('list',null,{cursor:result.nextCursor});
          if(version!==loadVersion)return false;
          if(!next.canPost||next.closedReason!==result.closedReason){setPosting(false);return load();}
          if(!next.items.length||next.nextCursor===result.nextCursor)break;
          result.items.push(...next.items);result.nextCursor=next.nextCursor;
        }
      }
      const seen=new Set(roots.map(row=>row.id));roots=append?[...roots,...result.items.filter(row=>!seen.has(row.id))]:result.items;cursor=result.nextCursor;render(append);updateCount();retried=false;return true;
    }catch(error){
      if(version!==loadVersion)return false;
      unavailable(error,true);
      // One fresh list check per outage. Never replay a write or reuse old content.
      if(!retried&&!document.hidden&&['read_interrupted','publication_interrupted'].includes(error.code)){
        const pausedVersion=loadVersion;
        retried=true;
        $('#availability').textContent=(error.code==='read_interrupted'?'留言連線中斷':'暫時無法確認此頁公開狀態')+'，將自動重試。';
        retryTimer=setTimeout(()=>{
          retryTimer=null;
          if(pausedVersion===loadVersion&&!document.hidden&&!busy)load();
        },2000);
      }
      return false;
    }
  }
  function resetVerification(){token='';if(window.turnstile && widget!==null)window.turnstile.reset(widget);}
  function finishPending(){
    follow=true;
    const unchanged=JSON.stringify(draft())===pending.draft;
    pending=null;savePending();
    if(unchanged){$('#content').value='';$('#spoiler').checked=false;$('#reply-target').value='';$('#reply-name').textContent='';$('#reply-banner').hidden=true;try{localStorage.removeItem(storageKey+':draft');}catch{}}
    $('#notice').textContent=unchanged?'留言已送出。':'先前的留言已確認送出，目前草稿已保留。';updateCount();resetVerification();
  }
  $('#form').addEventListener('input',()=>{save();updateCount();});
  $('#cancel-reply').onclick=()=>{$('#reply-target').value='';$('#reply-name').textContent='';$('#reply-banner').hidden=true;save();};
  $('#clear-draft').onclick=()=>{
    if(busy)return;
    pending=null;savePending();
    $('#content').value='';$('#nickname').value='';$('#spoiler').checked=false;$('#reply-target').value='';$('#reply-name').textContent='';$('#reply-banner').hidden=true;
    try{localStorage.removeItem(storageKey+':draft');}catch{}
    updateCount();$('#notice').textContent='草稿已清除。';
  };
  const checkPending=()=>api('result',{postId:pending.body.postId,asOwner:ownerMode});
  $('#check-pending').onclick=async()=>{if(!pending || busy||signing||expired)return;busy=true;loadVersion++;updateCount();try{const result=await checkPending();if(result.accepted){finishPending();await load();}else $('#notice').textContent='尚未查到成功紀錄；按「送出留言」會沿用原投稿識別碼重試。';}catch(error){unavailable(error);$('#notice').textContent=message(error);}finally{busy=false;updateCount();}};
  $('#form').onsubmit=async event=>{
    event.preventDefault();if(busy || signing || expired || !canPost)return;
    loadVersion++;
    const value=draft(),snapshot=JSON.stringify(value);
    busy=true;updateCount();$('#notice').textContent='正在確認投稿…';
    try {
      if(pending){
        const result=await checkPending();
        if(result.accepted===true){finishPending();await load();return;}
        if(result.accepted!==false)throw Error('invalid_response');
        if(snapshot!==JSON.stringify(draft())){$('#notice').textContent='草稿已變更，請確認內容後再送出。';return;}
      }
      if(!canPost)return;
      if(!ownerMode&&!token){$('#notice').textContent='請完成「我不是機器人」驗證。';return;}
      // Keep the ID across retries, including edits. A delayed original submission
      // can then only be reconciled or rejected as a conflict, never duplicated.
      const postId=pending?.body.postId||crypto.randomUUID();
      pending={body:{postId,...(ownerMode?{asOwner:true}:{nickname:value.nickname}),content:value.content,spoiler:value.spoiler,replyToId:value.replyToId},draft:snapshot};savePending();
      const result=await api('post',ownerMode?pending.body:{...pending.body,token});
      if(result.accepted!==true||result.id!==postId)throw Error('invalid_response');
      finishPending();await load();
    }catch(error){
      unavailable(error);$('#notice').textContent=message(error);
      if(error.code==='request_id_conflict'&&pending){
        // The original request won the race. Never clear the newer text when checking it.
        pending.draft=null;savePending();
        $('#notice').textContent='先前的投稿可能已送出。請先確認上次投稿結果，目前草稿會保留。';
      }
      if(error.status===400 || error.status===429 || (error.status===403 && error.code!=='verification_failed')){pending=null;savePending();}
      resetVerification();
    }finally{busy=false;updateCount();}
  };
  const widgetSize=selector=>$(selector).clientWidth<300?'compact':'normal';
  let reportSize;
  function mountReport(){
    if(!$('#report-dialog').open||!window.turnstile)return;
    if(reportWidget!==null)window.turnstile.remove(reportWidget);
    reportToken='';$('#report-status').textContent='';
    reportSize=widgetSize('#report-verification');
    reportWidget=window.turnstile.render('#report-verification',{sitekey,action:'report',size:reportSize,callback:value=>reportToken=value,'expired-callback':()=>reportToken=''});
  }
  function openReport(row){
    reportTarget=row.id;$('#report-form').reset();$('#report-dialog').showModal();
    $('#report-status').textContent='驗證載入中，若無法載入請取消後重新開啟檢舉。';
    if(window.turnstile)mountReport();else ensureVerification();
  }
  $('#close-report').onclick=()=>$('#report-dialog').close();
  $('#report-form').onsubmit=async event=>{
    event.preventDefault();const button=$('#send-report');button.disabled=true;
    try{if(!reportToken){$('#report-status').textContent='請先完成驗證。';return;}await api('report',{id:crypto.randomUUID(),commentId:reportTarget,reason:$('#report-reason').value,detail:$('#report-detail').value,token:reportToken});$('#report-dialog').close();$('#notice').textContent='檢舉已收到，將由站主判斷處理。';}
    catch(error){unavailable(error);$('#report-status').textContent=message(error);if(window.turnstile && reportWidget!==null)window.turnstile.reset(reportWidget);}
    finally{button.disabled=false;}
  };
  $('#reload').onclick=()=>{if(!busy&&!signing){follow=true;return load();}};$('#more').onclick=()=>{if(!busy&&!signing)return load(true);};
  function jumpTo(target){
    const el=$(target);
    el.focus({preventScroll:true});
    el.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
  }
  if(!home)$('#read-comments').onclick=()=>jumpTo('#discussion');
  if(!home)$('#back-to-form').onclick=()=>jumpTo('#reader-heading');
  let currentSize;
  function setPosting(enabled){
    const opening=enabled&&!canPost;
    canPost=enabled;
    $('#fields').disabled=!enabled;
    for(const id of home?['form','storage-note','subtitle']:['form','storage-note','back-to-form','read-comments','subtitle'])$('#'+id).hidden=!enabled;
    if(opening&&!ownerMode){
      ensureVerification();
      if(window.turnstile&&widget===null)mountVerification();
    }else if(!enabled&&widget!==null){
      window.turnstile.remove(widget);widget=null;token='';
    }
  }
  function mountVerification(){
    if(!canPost||ownerMode)return;
    currentSize=widgetSize('#verification');token='';
    if(widget!==null)window.turnstile.remove(widget);
    widget=window.turnstile.render('#verification',{sitekey,action:'comment',size:currentSize,
      ...(home?{appearance:'interaction-only','before-interactive-callback':()=>$('#verification').scrollIntoView({block:'nearest'})}:{}),
      callback:value=>{token=value;if(home&&$('#notice').textContent==='請完成「我不是機器人」驗證。')$('#notice').textContent='';},'expired-callback':()=>token='','error-callback':()=>{$('#notice').textContent='驗證載入失敗，請重新載入。';token='';}});
  }
  window.readerTurnstileReady=()=>{
    mountVerification();mountReport();
    if(window.ResizeObserver){
      const observer=new ResizeObserver(()=>{
        if(currentSize!==widgetSize('#verification'))mountVerification();
        if($('#report-dialog').open&&reportSize!==widgetSize('#report-verification'))mountReport();
      });
      observer.observe($('#verification'));observer.observe($('#report-verification'));
    }
  };
  let verification;
  function ensureVerification(){
    if(verification){verification.retry();return;}
    verification=verificationLoader(window,document,()=>window.readerTurnstileReady(),state=>{
      $('#verification-status').textContent=state==='failed'?'驗證載入逾時或失敗。你仍可閱讀留言，草稿會保留，請重試驗證。':state==='ready'?(home?'':'請完成驗證後投稿。'):'驗證載入中…';
      $('#retry-verification').hidden=ownerMode||state!=='failed';
      if(state==='failed'&&$('#report-dialog').open)$('#report-status').textContent='驗證載入失敗，請取消後重新開啟檢舉。';
    });
  }
  $('#retry-verification').onclick=ensureVerification;
  setPosting(false);load();setInterval(()=>{if(!document.hidden && !busy&&!signing)load(false,true);},30000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden && !busy&&!signing)load();});
}

const readerStyle=`body{overflow-wrap:anywhere}.meta strong,.check input{min-width:0}.check input{flex:none}.meta strong{max-width:100%}dialog{max-height:calc(100dvh - 16px);overflow-y:auto}#verification,#report-verification{max-width:100%}@media(max-width:480px){body input:not([type=checkbox]),body select,body textarea{font-size:16px}body dialog{padding:14px}body .actions button,body .page-heading button,body .reply-banner button{min-height:44px}body .check{min-height:44px}}:root{color-scheme:light dark;--bg:#fff;--text:#37352f;--line:#e9e9e7;--muted:#67655f;--on-accent:white;--soft:#f7f7f5;--accent:#6d4c76;font:15px/1.7 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}@media(prefers-color-scheme:dark){:root{--bg:#191919;--text:#e4e3df;--line:#373736;--muted:#aaa7a0;--soft:#252525;--accent:#c5a1d0;--on-accent:#191919}}*{box-sizing:border-box}body{background:var(--bg);color:var(--text);max-width:780px;margin:0 auto;padding:24px 22px}h1{font-size:24px;letter-spacing:.02em;margin:0 0 4px}h2{font-size:18px}p{margin:6px 0}.subtitle,.muted,time,.identity{color:var(--muted);font-size:12px}.test-note{font-size:11px;letter-spacing:.08em;color:var(--muted);margin-bottom:12px}label{display:block;margin-top:14px}input:not([type=checkbox]),textarea,select{width:100%;background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:6px;padding:10px 12px;font:inherit}input:focus,textarea:focus,select:focus{outline:2px solid var(--accent);outline-offset:2px}textarea{resize:vertical;min-height:120px}button{font:inherit;min-height:40px;cursor:pointer;border:1px solid var(--line);border-radius:5px;background:var(--bg);color:var(--text);padding:6px 13px}button:hover{background:var(--soft)}button:disabled{opacity:.5;cursor:default}button.primary{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}fieldset{border:0;padding:0;margin:0;min-width:0}.field-count{text-align:right;font-size:12px;color:var(--muted)}.check{display:flex;align-items:center;gap:8px;margin:8px 0 14px}input[type=checkbox]{width:17px;height:17px;accent-color:var(--accent)}.form-actions,.actions{display:flex;gap:8px;flex-wrap:wrap}.form-actions{margin-top:12px}.actions button{font-size:12px;min-height:36px;border-color:transparent;color:var(--muted);padding:3px 10px}.notice{font-size:13px;color:var(--accent);min-height:24px;margin:8px 0}.availability{padding:10px 0;font-size:13px;color:var(--muted)}.divider{border:0;border-top:1px solid var(--line);margin:28px 0}.thread{border-bottom:1px solid var(--line);padding:15px 0}.comment .meta{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.meta strong{font-size:14px}.meta time{margin-left:auto}.owner{font-size:11px;background:var(--soft);color:var(--accent);padding:0 6px;border-radius:3px}.content{white-space:pre-wrap;overflow-wrap:anywhere;margin:10px 0}.removed{font-size:13px;color:var(--muted)}.replies{margin-left:18px;border-left:2px solid var(--line);padding-left:16px}.reply{padding:12px 0}.reply-to{font-size:12px;color:var(--muted)}.spoiler{background:var(--soft);border:1px solid var(--line);border-radius:6px;padding:10px;margin:10px 0}.spoiler summary{cursor:pointer;color:var(--accent);font-size:13px}.more{display:block;margin:12px auto;font-size:13px}.empty{color:var(--muted);padding:20px 0;text-align:center}.reply-banner{background:var(--soft);padding:8px 10px;border-radius:5px;font-size:13px}.reply-banner button{margin-left:8px;font-size:12px;min-height:32px}dialog{background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:10px;padding:24px;width:min(94vw,460px)}dialog::backdrop{background:#0007}.page-heading{display:flex;align-items:center;gap:12px;justify-content:space-between}.page-heading button{font-size:12px;min-height:36px}@media(max-width:480px){body{padding:18px 12px}.meta time{width:100%;margin-left:0}.replies{margin-left:8px;padding-left:12px}.form-actions .primary{flex:1;min-height:44px}}
@media(max-width:255px){
  body{padding:10px 6px}
  .page-heading{display:block}
  .page-heading h1{font-size:18px;line-height:1.45}
  .page-heading button{width:100%;margin:4px 0}
  .test-note{font-size:10px;letter-spacing:0;margin:0 0 6px}
  .form-actions,.actions{display:grid;grid-template-columns:minmax(0,1fr)}
  button,.reply-banner button{min-width:0;max-width:100%;margin-left:0;padding-inline:3px;overflow-wrap:anywhere}
  body dialog{width:100%;max-width:100%;padding:6px}
  .replies{margin-left:2px;padding-left:4px}
  .spoiler,.reply-banner{padding:4px}
  .check{gap:3px}
  select,textarea,input:not([type=checkbox]){min-width:0;padding-inline:4px}
  .identity{overflow-wrap:anywhere}
}
@media(max-width:190px){
  #verification,#report-verification{overflow-x:auto}
  .page-heading h1{font-size:16px}
  .test-note{letter-spacing:0}
  .check{display:block}
  body{padding-inline:2px}
  body dialog{padding-inline:2px}
}`;

export const renderReader=(key,production=false,chat=false)=>'<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+(chat?site.chatTitle:site.title)+'｜guestbook</title><style>[hidden]{display:none!important}'+readerStyle+`
.heading-tools,.discussion-heading,.field-label{display:flex;align-items:center;gap:6px;justify-content:space-between;flex-wrap:wrap}
#owner-login{font-size:12px;line-height:1.5;min-height:30px;padding:4px 2px;color:var(--muted);background:transparent;border:0;white-space:nowrap;margin:0 0 0 auto;width:auto}
#owner-login:hover{text-decoration:underline;color:var(--accent)}
.mast>div{flex-wrap:wrap}
#owner-label{display:flex;align-items:center;flex-wrap:wrap;gap:6px;color:#655024;font-size:14px;margin:3px 0}
#owner-label .owner{font-size:11px;padding:1px 6px;background:var(--soft);border-radius:5px;color:var(--accent)}
#owner-state,#owner-fallback,#owner-leave{color:var(--accent);font-size:12px}
#owner-leave{background:transparent;border:0;padding:2px 4px;min-height:28px}
#availability:empty{display:none}
#reader-heading,#discussion{scroll-margin-top:64px}
.subtitle{font-size:14px;margin-bottom:2px}
#form:not([hidden]) + .availability{font-size:10px;text-align:center;margin:5px 0 0;padding:0}
.heading-tools button,.discussion-heading button{min-height:44px;font-size:13px;padding:5px 10px}
#read-comments,#back-to-form{color:var(--accent);border-color:transparent}
.field-label{margin:12px 0 4px}
.field-label label,.field-label p,.discussion-heading h2{margin:0}
#notice:empty{display:none}
#verification{display:flex;align-items:center;justify-content:safe center}#verification>div{flex:none}
@media(max-width:480px){
  body{padding-block:10px 16px}
  .test-note{margin:0 0 4px}
  .page-heading{gap:6px;flex-wrap:wrap}
  .page-heading h1{font-size:20px;line-height:1.35;margin:0}
  .availability{margin:2px 0 10px;padding:0}
  .field-label{margin-top:8px}
  #content{display:block;height:104px;min-height:96px;line-height:1.5}
  #nickname{height:44px}
  body .check{margin:4px 0 8px;font-size:14px}
  #verification-status{text-align:center;margin:4px 0}
  .form-actions{margin-top:8px}
  #storage-note{margin-top:8px}
  .divider{margin:16px 0 8px}
}
@media(max-height:400px){
  body{padding-block:6px}
  .test-note,.availability{margin:0;padding:0}
  .field-label{margin-top:6px}
  #content{display:block;min-height:84px;height:88px}
  #nickname{height:44px}
}
@media(max-width:255px){
  .page-heading h1{font-size:16px}
  .heading-tools,.discussion-heading{gap:2px}
  .heading-tools button,.discussion-heading button{width:auto;flex:auto;padding-inline:2px}
  .field-label{gap:0}
}
`+(chat?homeStyle:novelStyle)+'</style></head><body>'+(chat?homeHeader:`
<div style="display:flex;align-items:center;flex-wrap:wrap"><p class="test-note">GUESTBOOK${production?'':' · 隔離測試'}</p>${ownerTools}</div><div class="page-heading"><h1 id="reader-heading" tabindex="-1">${site.title}</h1><div class="heading-tools"><button id="read-comments" type="button" hidden>看留言 ↓</button><button id="reload" type="button">重新載入</button></div></div><p id="subtitle" class="subtitle" hidden>${site.subtitle}</p>
<form id="form" hidden><fieldset id="fields" disabled>
<div id="reply-banner" class="reply-banner" hidden>回覆 <span id="reply-name"></span><button id="cancel-reply" type="button">取消回覆</button></div><input id="reply-target" type="hidden">
${ownerLabel}<div id="guest-fields"><div class="field-label"><label for="nickname">暱稱 <span class="muted">（選填）</span></label><p id="nickname-count" class="field-count">0 / 30 字</p></div><input id="nickname" name="nickname" autocomplete="nickname" placeholder="匿名讀者" aria-describedby="nickname-count"></div>
<div class="field-label"><label for="content">你的留言</label><p id="content-count" class="field-count">0 / 1,000 字</p></div><textarea id="content" name="content" rows="5" required placeholder="讀完這篇文章，有什麼想分享的嗎？" aria-describedby="content-count"></textarea>
<label class="check"><input id="spoiler" type="checkbox">這則留言含有劇透，預設收合</label><div id="verification"></div><p id="verification-status" class="muted" role="status">驗證將於留言框載入後啟動。</p><button id="retry-verification" type="button" hidden>重試驗證</button>
<div class="form-actions"><button id="send" class="primary" type="submit" disabled>送出留言</button><button id="clear-draft" type="button">清除草稿</button></div></fieldset></form>
<p id="availability" class="availability" role="status">正在確認留言區…</p>
<button id="check-pending" type="button" hidden>確認上次投稿結果</button><p id="notice" class="notice" role="status" aria-live="polite"></p><p id="storage-note" class="muted"><span>草稿會保存在此瀏覽器；投稿成功後自動清除。</span></p>
<hr class="divider"><div class="discussion-heading" id="discussion" tabindex="-1"><h2>大家的留言</h2><button id="back-to-form" type="button">回到表單 ↑</button></div><div id="comments"></div><button id="more" class="more" type="button" hidden>載入更多留言</button>
`)+`<dialog id="report-dialog"><h2>檢舉留言</h2><form id="report-form"><label for="report-reason">原因（必選）</label><select id="report-reason" required><option value="">請選擇原因</option><option value="spam">垃圾訊息／廣告</option><option value="abuse">攻擊／不適當內容</option><option value="spoiler">未標示劇透</option><option value="other">其他</option></select><label for="report-detail">補充說明（選填，最多 500 字）</label><textarea id="report-detail" rows="3" maxlength="500"></textarea><div id="report-verification"></div><p id="report-status" role="status"></p><div class="form-actions"><button id="send-report" class="primary" type="submit">送出檢舉</button><button id="close-report" type="button">取消</button></div></form></dialog>
`+'<script>('+readerClient.toString()+')('+JSON.stringify(key)+','+readerVerificationLoader.toString()+','+readerNeedsPause.toString()+','+JSON.stringify(chat?homeId:null)+','+ownerLogin.toString()+','+JSON.stringify(site.ownerName)+');</script></body></html>';

export const readerHtml=renderReader(readerTestSitekey);
function readerAdminClient(production=false,home,ownerName){
  const $=s=>document.querySelector(s);
  const params=new URL(location.href).searchParams;
  const notion=params.get('surface')==='notion',focus=params.get('comment');
  const source=notion?'notion':'admin',open=new Set(),drafts=new Map();
  const node=(tag,text)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;return el;};
  const link=(label,id)=>{const a=node('a',label);a.href='https://www.notion.so/'+id.replaceAll('-','');a.target='_blank';a.rel='noopener';return a;};
  const time=ms=>new Date(ms).toLocaleTimeString('zh-TW',{hour12:false});
  let last,loading=0,trash=false,lite=false;
  const pages=[null];
  function switchView(next){
    if(trash===next)return;
    trash=next;
    pages.length=1;
    open.clear();
    $('#inbox').setAttribute('aria-pressed',String(!trash));
    $('#trash').setAttribute('aria-pressed',String(trash));
    $('#list').replaceChildren();
    $('#list-state').textContent='正在讀取…';
    return load();
  }
  $('#inbox').onclick=()=>switchView(false);
  $('#trash').onclick=()=>switchView(true);
  $('#login-link').href='/p2?reader=1&surface='+source+(focus?'&comment='+encodeURIComponent(focus):'');
  async function call(action,body={}){
    const res=await fetch('/reader/admin/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await res.json();
    if(!res.ok){
      if(res.status===401){$('#panel').hidden=true;$('#login-link').hidden=false;$('#list').replaceChildren();}
      if(res.status===423&&data.error==='busy_retry_same_request')throw Error('系統忙碌，這次操作尚未儲存。請稍後重試。');
      throw Error(data.error==='unauthorized'?'請先登入站主帳號。':data.error==='invalid_reply_content'?'請輸入 1 至 1,000 字的回覆。':data.error);
    }
    return data;
  }
  function button(label,fn,style=''){
    const b=node('button',label);b.type='button';
    if(style)b.className=style;
    b.onclick=async()=>{b.disabled=true;try{await fn();}catch(e){$('#status').textContent=e.message;}finally{b.disabled=false;}};
    return b;
  }
  async function change(field,target,value,deletion){
    const op={field,target,value,source,deletion};
    if(!last||JSON.stringify(op)!==last.payload||last.done)last={payload:JSON.stringify(op),body:{...op,operationId:crypto.randomUUID()}};
    const entry=last;
    const result=await call('action',entry.body);entry.done=true;
    if(field==='reply'||field==='content')drafts.delete(field+target);
    if(field==='deleted'||field==='purge')open.delete(target);
    if(await load()){
      $('#status').textContent=result.duplicate?'操作已受理，沒有重複寫入。':lite?'已儲存。':'已儲存，背景同步中。';
      if(field==='deleted'&&!result.duplicate){
        const note=$('#list-state');
        note.textContent=(value?'已移至垃圾桶。':'已復原至留言清單。')+note.textContent;
      }
    }
  }
  function composer(c,field,label,initial){
    const key=field+c.id,box=node('details'),summary=node('summary',label),input=node('textarea');
    input.setAttribute('aria-label',label);input.value=drafts.get(key)??initial;box.open=drafts.has(key);
    input.oninput=()=>drafts.set(key,input.value);
    box.append(summary,input,button(field==='reply'?'送出站主回覆':'儲存修改',()=>change(field,c.id,input.value),'primary'));
    return box;
  }
  const archivePanel=node('details');
  function renderAlerts(state){
    const stamp=ms=>new Date(ms).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
    archivePanel.append(node('h3','異常通知'),node('p',state.mail?'異常持續 5 分鐘後寄信，恢復時再通知一次。':'通知信尚未啟用，請在此查看異常。'));
    for(const key of lite?['backup']:['backup','notion']){
      const s=state.monitor[key],last=s?.lastMail;
      const status=!s?'等待首次檢查':s.since!=null?'自 '+stamp(s.since)+' 起異常':s.pending?'已恢復':key==='backup'&&state.unavailable?'目前無法確認':'最近檢查正常';
      const retry=s?.pending&&state.mail?(s.retryAt?'，預計於 '+stamp(s.retryAt)+' 後重試':'，等待寄信'):'';
      archivePanel.append(node('p',(key==='backup'?'每日備份':'Notion 同步')+' · '+status+retry));
      if(last)archivePanel.append(node('small',stamp(last.at)+(last.alert?' 異常信':' 恢復信')+(last.accepted?'已由 Cloudflare 受理':'未確認受理')));
    }
    const test=state.mailTest;
    if(test)archivePanel.append(node('p',stamp(test.at)+' 測試信'+(test.result==='accepted'?'已由 Cloudflare 受理，請查看信箱。':test.result==='failed'?'未確認受理，請檢查寄信設定。':'處理中或結果未明。')));
    if(state.mail&&!production){
      const note=node('p','只寄到指定的站主信箱，每 10 分鐘限一次。');
      archivePanel.append(note,button('寄送測試信',async()=>{
        const {result}=await call('archive',{mode:'test-mail'});
        if(result==='cooldown')note.textContent='距上次測試未滿 10 分鐘，這次沒有寄信。';
        else await archiveView();
      }));
    }
    archivePanel.append(button('重新檢查通知狀態',archiveView));
  }
  async function archiveView(){
    const report=node('p','正在查詢備份…');
    archivePanel.replaceChildren(node('summary','備份與還原驗證'),report);
    try{
      const state=await call('archive',{mode:'status'});
      renderAlerts(state);
      if(state.unavailable)throw Error('無法讀取備份庫');
      const latest=state.archives[0];
      report.textContent=latest?'最近備份 '+latest.date+' · '+latest.bytes+' bytes · 已保留 '+state.archives.length+' 天份':'等待排程建立第一份備份';
      archivePanel.append(node('p','每日依台北日期備份，保留最近 30 天。還原演練不覆寫現有留言。'));
      if(state.size)archivePanel.append(node('p',(state.size>=400000000?'接近容量上限 · ':'')+'備份庫已使用 '+(state.size/1000000).toFixed(2)+' / 500 MB'));
      if(state.drill){
        const d=state.drill;
        archivePanel.append(node('p','最近驗證成功 · '+new Date(d.at).toLocaleString('zh-TW')+' · '+new Date(d.day*86400000).toISOString().slice(0,10)+' 備份，共 '+d.comments+' 筆（含 '+d.replies+' 則回覆），'+d.ops+' 筆操作，已刪除 '+d.deleted+' 筆，已清除 '+d.purged+' 筆。'));
      }
      if(latest){
        const select=node('select');select.setAttribute('aria-label','備份日期');
        for(const a of state.archives){const option=node('option',a.date);option.value=a.day;select.append(option);}
        archivePanel.append(select,button('驗證還原至隔離表',async()=>{
          report.textContent='正在驗證…';
          try{await call('archive',{mode:'drill',day:Number(select.value)});await archiveView();}
          catch{report.textContent='還原驗證失敗，現有留言未變更。';}
        }));
      }
    }catch{report.textContent='備份狀態無法確認，請檢查備份庫。';}
  }
  if(!notion&&!focus){
    archivePanel.append(node('summary','備份與還原驗證'));
    archivePanel.ontoggle=()=>{if(archivePanel.open)archiveView();};
    $('#settings').after(archivePanel);
  }
  function renderBoards(books){
    const panel=$('#books'),title=node('input');
    title.placeholder='例如：旅行手記';title.maxLength=80;
    const label=node('label','新文章留言板名稱');
    label.append(title);
    panel.append(node('h2','我的留言板'),label,button('新增文章留言板',async()=>{
      if(!title.value.trim())throw Error('請先輸入留言板名稱。');
      await call('boards',{operationId:crypto.randomUUID(),mode:'create',title:title.value});
      await load();
    },'primary'));
    for(const b of books){
      const id=b.book_id,box=node('section'),url=location.origin+(id===home?'/home':'/reader?book='+id);
      const link=node('a',b.title);link.href=url;link.target='_blank';link.rel='noopener';
      const field=node('input');field.value=url;field.readOnly=true;field.setAttribute('aria-label',b.title+' 嵌入網址');
      box.append(link,field,button('複製嵌入網址',async()=>{
        try{await navigator.clipboard.writeText(url);$('#status').textContent='已複製，請貼到 Notion 的 /embed。';}
        catch{field.select();$('#status').textContent='請手動複製已選取的網址。';}
      }));
      for(const [key,text] of [['visible','公開顯示'],['enabled','開放投稿']]){
        const control=node('input'),label=node('label',' '+text);label.className='check';
        control.type='checkbox';control.checked=!!b[key];label.prepend(control);box.append(label);
        control.onchange=async()=>{
          control.disabled=true;
          try{
            if(key==='enabled')await change(key,id,control.checked);
            else{await call('boards',{operationId:crypto.randomUUID(),mode:key,target:id,visible:control.checked});await load();}
          }catch{control.checked=!!b[key];$('#status').textContent='設定未更新，請重新讀取。';}
          finally{control.disabled=false;}
        };
      }
      panel.append(box);
    }
  }
  function purgeControl(c){
    const box=node('details'),label=node('label','請輸入「永久清除 '+c.id.slice(0,8)+'」'),input=node('input');
    box.className='danger';
    label.append(input);
    box.append(node('summary','永久清除'),node('p','清除後無法復原。會移除原文、暱稱與檢舉補充文字，回覆保留。先前備份會隨保留期限到期。'),label,button('確認永久清除',async()=>{
      if(input.value!=='永久清除 '+c.id.slice(0,8))throw Error('請輸入完整確認文字。');
      await change('purge',c.id,input.value,c.deletion);
      drafts.delete('content'+c.id);
    },'danger'));
    return box;
  }
  async function load(){
    const n=++loading;
    try{
      const data=await call('list',{focus,before:pages.at(-1),trash});if(n!==loading)return;
      if(!data.comments.length&&pages.length>1){pages.pop();return load();}
      const {management:m}=data;lite=!!data.lite;
      $('#panel').hidden=false;$('#login-link').hidden=true;
      $('#status').textContent=notion?'Notion 管理操作區':'獨立管理頁';
      $('#books').replaceChildren();$('#list').replaceChildren();$('#history').replaceChildren();
      $('#trash-count').textContent='（'+data.trashCount+'）';
      $('#list-state').textContent=data.comments.length
        ?(trash?'展開留言可查看原文或復原。':'')
        :trash?'垃圾桶是空的。':focus&&data.trashCount?'這裡沒有顯示中的留言，可到垃圾桶查看。':'目前沒有留言。';
      $('#settings').hidden=!!focus;$('#paused').checked=data.paused;
      if(archivePanel.open)archiveView();
      $('#sync').replaceChildren();
      if(lite){
        $('#sync').append(node('p','基礎版 · 取消 Notion 發布後，請在這裡關閉「公開顯示」以隱藏整個留言板。'));
        renderBoards(data.books);
      }else{
      if(['cron','queue'].includes(m.lastSync?.trigger))$('#sync').append(node('p',(m.lastSync.trigger==='cron'?'排程':'佇列')+'檢查 '+m.lastSync.synced+' 筆 · 無變更 '+(m.lastSync.unchanged??'—')+' 筆 · 單頁補查 '+(m.lastSync.supplemental??'—')+' 筆'));
      if(!m.config)$('#sync').append(production?node('p','尚未設定管理資料庫'):button('連接隔離 Notion 管理資料庫',async()=>{await call('connect');await load();}));
      else $('#sync').append(link('開啟 Notion 留言管理資料庫',m.config.databaseId),node('p',m.lastSync?'最近背景同步 '+time(m.lastSync.finishedAt)+' · '+m.lastSync.errors.length+' 個錯誤':'等待首次背景同步'));
      if(production&&!notion&&!focus){
        const age=stamp=>Math.max(0,Math.floor((m.checked-stamp)/1000));
        const cron=m.lastCron?'最近排程完成於 '+age(m.lastCron)+' 秒前':'尚無每分鐘排程紀錄';
        const queue=m.lastQueue?'最近佇列同步成功於 '+age(m.lastQueue)+' 秒前':'尚無佇列同步成功紀錄';
        $('#sync').append(node('p',cron+' · '+queue));
        if(m.lastCron&&age(m.lastCron)>120){
          const warning=node('p','已超過兩分鐘沒有排程紀錄，請檢查 Cloudflare 排程與備份狀態。');
          warning.setAttribute('role','alert');$('#sync').append(warning);
        }
        if(Number.isSafeInteger(m.mainBytes)){
          const near=m.mainBytes>=400000000;
          const capacity=node('p',(near?'接近容量上限 · ':'')+'留言主庫已使用 '+(m.mainBytes/1000000).toFixed(2)+' / 500 MB');
          if(near)capacity.setAttribute('role','alert');
          $('#sync').append(capacity);
        }
      }
      if(!notion&&!focus){
        const cfg=data.catalog;
        const runCatalog=async mode=>{
          $('#status').textContent='正在檢查文章資料庫…';
          await call('catalog',{mode});await load();
        };
        const front=production&&data.books.find(b=>b.book_id===home);
        if(front){
          const toggle=node('input'),label=node('label',' 開放首頁留言');
          toggle.type='checkbox';toggle.checked=!!front.enabled;
          toggle.onchange=async()=>{
            toggle.disabled=true;
            try{await change('enabled',home,toggle.checked);}
            catch(e){toggle.checked=!!front.enabled;$('#status').textContent=e.message;}
            finally{toggle.disabled=false;}
          };
          label.prepend(toggle);
          $('#books').append(node('h2','首頁留言板'),link('開啟首頁',home),label);
        }
        const novels=data.books.filter(b=>!production||b.book_id!==home);
        $('#books').append(node('h2','文章留言框自動化'));
        if(!cfg)$('#books').append(production?node('p','尚未設定文章資料庫'):button('建立隔離文章資料庫',()=>runCatalog('setup')));
        else{
          const last=cfg.last;
          $('#books').append(link('開啟文章留言開關',cfg.database),node('p',production?'在 Notion 勾選「開放留言」，新心得發布後會自動加入專屬留言框。取消勾選會暫停投稿並保留原有留言。':'在 Notion 勾選「開放留言」，系統每分鐘巡查。取消勾選會保留留言並暫停新投稿。'),
            button('立即檢查留言框',()=>runCatalog('scan'),'primary'),
            node('p',last?'最近巡查 '+time(last.finished)+' · 已勾選 '+novels.filter(b=>b.enabled).length+' / '+novels.length+' · 本輪新增 '+last.added+' · 錯誤 '+last.errors.length:'等待首次巡查'));
          for(const issue of last?.errors||[])$('#books').append(node('p','將自動重試 · '+(issue.id?.slice(0,8)||'資料庫')+' · '+issue.error));
          if(!production){
            const layout=node('details');
            layout.append(node('summary','隔離測試 · 留言框高度'));
            if(!cfg.layout)layout.append(button('建立私人高度範本與樣本',()=>runCatalog('prepareLayout')));
            else{
              layout.append(link('開啟高度範本',cfg.layout.template),node('p','只需在範本調整一次大小。測試會把範本附加到下方的停用樣本，並改用樣本自己的留言網址。'),link('查看高度樣本',cfg.layout.target));
              if(cfg.layout.checked)layout.append(node('p','新建留言框會沿用範本尺寸，既有留言框維持原樣。請保留範本中的單一預覽框。'));
              else layout.append(button('測試套用高度範本',()=>runCatalog('testLayout')));
            }
            $('#books').append(layout);
          }
        }
      }
      const catalogBooks=production?data.books.filter(b=>b.book_id!==home):data.books;
      const bookList=production&&catalogBooks.length>10?node('details'):$('#books');
      if(bookList!==$('#books')){
        bookList.append(node('summary','查看 '+catalogBooks.length+' 本文章的留言開關'));
        $('#books').append(bookList);
      }
      for(const b of catalogBooks){
        if(production||data.catalog?.ids.includes(b.book_id)){
          const state=!b.enabled?'本篇已停用投稿':data.paused?'本篇已勾選，全站暫停投稿':'本篇已勾選，投稿時會確認發布狀態';
          const line=node('p');line.append(link(b.title,b.book_id),node('span',' · '+state));bookList.append(line);continue;
        }
        const line=node('p'),toggle=node('input'),label=node('label',b.title+' 開放投稿');
        toggle.type='checkbox';toggle.checked=!!b.enabled;toggle.onchange=()=>change('enabled',b.book_id,toggle.checked).catch(e=>$('#status').textContent=e.message);
        label.prepend(toggle);const a=node('a','開啟讀者留言區');a.href='/reader?book='+b.book_id;a.target='_blank';
        line.append(label,a,button('下次投稿模擬回應失敗',()=>call('fault_once',{book:b.book_id})));$('#books').append(line);
      }
      }
      for(const c of data.comments){
        if(focus&&c.id!==focus&&c.reply_to_id!==focus)continue;
        const info=m.mirrors.find(item=>item.comment_id===c.id);
        const title=data.books.find(b=>b.book_id===c.book_id)?.title;
        const article=node('article');article.className=c.parent_id?'thread reply':'thread';article.id='row-'+c.id;
        const summary=node('summary',title+' · '+c.nickname+' · '+c.id.slice(0,8)+' · '+time(c.created_at)+(c.deleted?' · 已刪除':'')+(c.edited_at?' · 已編輯':'')+(notion&&c.unread?' · 未讀':''));
        const pendingReports=!c.purged&&c.latest_report>(c.reviewed||0);
        if(c.report_count&&!c.purged)summary.textContent+=pendingReports?' · 檢舉待處理':' · 檢舉已處理';
        const detail=node('details');detail.open=notion||open.has(c.id);
        detail.ontoggle=()=>{
          if(!detail.isConnected||notion)return;
          if(!detail.open){open.delete(c.id);return;}
          if(open.has(c.id))return;
          open.add(c.id);
          if(c.unread)change('unread',c.id,false).catch(e=>$('#status').textContent=e.message);
        };
        const content=node('p',c.content);content.className='content';
        detail.append(summary,content,node('p',(c.purged?'已永久清除':c.deleted?'已刪除，原文保留':'顯示中')+' · '+c.report_count+' 次檢舉'));
        if(!c.purged){
          if(c.deleted){
            detail.append(button('復原',()=>change('deleted',c.id,false),'primary'));
            if(c.deletion)detail.append(purgeControl(c));
          }else{
            detail.append(button('刪除',()=>change('deleted',c.id,true),'danger'));
            for(const [field,label] of [['spoiler',c.spoiler?'取消劇透':'標記劇透'],['unread',c.unread?'標為已讀':'標為未讀']]){
              detail.append(button(label,()=>change(field,c.id,!c[field])));
            }
            if(!c.owner)for(const [label,seconds] of [['封鎖投稿 30 分鐘',1800],['封鎖投稿 1 天',86400],['封鎖投稿 7 天',604800],['解除投稿封鎖',0]])detail.append(button(label,()=>change('block',c.id,seconds)));
            if(c.owner)detail.append(composer(c,'content',c.parent_id?'修改站主回覆':'修改站主留言',c.content));
            detail.append(composer(c,'reply','以'+ownerName+'回覆',''));
          }
        }
        const reports=data.reports.filter(r=>r.comment_id===c.id);
        if(reports.length){
          const box=node('details'),reasons={spam:'垃圾訊息／廣告',abuse:'攻擊／不適當內容',spoiler:'未標示劇透',other:'其他'};
          box.append(node('summary','查看全部檢舉'));
          for(const r of reports)box.append(node('p',new Date(r.created_at).toLocaleString('zh-TW')+' · '+reasons[r.reason]+(r.detail?' · '+r.detail:'')+(!c.purged&&r.seq>(c.reviewed||0)?' · 待處理':'')));
          if(pendingReports)box.append(button('將目前檢舉標為已處理',()=>change('reviewed',c.id,c.latest_report)));
          detail.append(box);
        }
        const synced=info&&info.version===info.desired&&info.mirrored_at&&!info.error;
        const event=m.log.find(o=>o.seq===info?.version);
        const start=event?.created_at||c.created_at;
        const state=info?.error?'同步失敗，將自動重試 · '+info.error:synced?'已同步 '+time(info.mirrored_at)+' · '+((info.mirrored_at-start)/1000).toFixed(2)+' 秒 · '+info.via+' · 版本 '+info.version:'等待同步';
        const note=node('p',state);note.className='muted';article.append(detail);if(!lite)article.append(note);
        if(info?.warning)article.append(node('p',info.warning));
        if(info?.page_id)article.append(link('在 Notion 管理此留言',info.page_id));
        $('#list').append(article);
      }
      if(pages.length>1)$('#list').append(button('上一頁',()=>{pages.pop();return load();}));
      if(data.next)$('#list').append(button('下一頁',()=>{pages.push(data.next);return load();}));
      for(const op of m.log){
        if(focus&&op.target!==focus&&op.id!==focus)continue;
        $('#history').append(node('p','#'+op.seq+' · '+time(op.created_at)+' · '+op.source+' · '+op.field+' · '+(op.field==='block'?'封鎖':op.target.slice(0,8))));
      }
      return true;
    }catch(e){
      if(n!==loading)return;
      $('#status').textContent=e.message;
      $('#list-state').textContent='清單未更新，請按「重新讀取」再試。';
    }
  }
  if(!production)$('#settings').append(button('建立／檢查兩篇隔離測試頁',async()=>{await call('setup');await load();}));
  if(production)$('#panel').prepend(button('登出',async()=>{
    const response=await fetch('/p2/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    if(response.ok)location.reload();else throw Error('登出未完成，請重試。');
  }));
  $('#paused').onchange=async()=>{
    const control=$('#paused'),requested=control.checked;
    control.disabled=true;
    try{await change('paused','global',requested);}
    catch(e){
      control.checked=!requested;
      await load();
      $('#status').textContent=e.message;
    }finally{control.disabled=false;}
  };
  $('#refresh').onclick=load;
  $('#retry').onclick=async()=>{if(!last)return;try{const result=await call('action',last.body);await load();$('#status').textContent=result.duplicate?'已忽略重複操作。':'已儲存。';}catch(e){$('#status').textContent=e.message;}};
  load();
}
export const renderAdmin=(production=false)=>'<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>讀者留言管理'+(production?'':'｜隔離測試')+'</title><style>'+adminStyle+'</style></head><body>'+adminHeading('讀者留言管理',production)+'<p id="status" role="status"></p><a id="login-link" hidden>使用站主帳號登入</a><button id="refresh">重新讀取</button><section id="panel" hidden><div id="settings"><label class="check"><input id="paused" type="checkbox">全站暫停讀者投稿</label><div id="books"></div></div><div id="sync"></div><h2>留言與檢舉</h2><div id="views" role="group" aria-label="切換留言清單"><button id="inbox" type="button" aria-controls="list" aria-pressed="true">留言清單</button><button id="trash" type="button" aria-controls="list" aria-pressed="false"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></svg>垃圾桶<span id="trash-count"></span></button></div><p id="list-state" role="status"></p><div id="list"></div><details><summary>操作紀錄</summary><button id="retry">重送上一操作</button><div id="history"></div></details></section><script>('+readerAdminClient.toString()+')('+production+','+JSON.stringify(homeId)+','+JSON.stringify(site.ownerName)+');</script></body></html>';
export const readerAdminHtml=renderAdmin();
