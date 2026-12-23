// Defer third-party resources until AFTER the iframe load event has completed.
// async scripts still delay that event if inserted while the document is loading.
export function readerVerificationLoader(win,doc,onReady,onState) {
  let state='idle',generation=0,script=null,timer=null,scheduled=false;
  const begin=()=>{
    scheduled=false;if(state==='loading'||state==='ready')return;
    const current=++generation;state='loading';onState(state);
    script=doc.createElement('script');script.async=true;
    script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    const failed=()=>{
      if(current!==generation||state!=='loading')return;
      state='failed';win.clearTimeout(timer);script.remove();onState(state);
    };
    script.onerror=failed;
    script.onload=()=>{
      if(current!==generation||state!=='loading')return;
      if(!win.turnstile){failed();return;}
      try{onReady();state='ready';win.clearTimeout(timer);onState(state);}catch{failed();}
    };
    timer=win.setTimeout(failed,12000);doc.head.append(script);
  };
  const schedule=()=>{if(!scheduled){scheduled=true;win.setTimeout(begin,0);}};
  if(doc.readyState==='complete')schedule();else win.addEventListener('load',schedule,{once:true});
  return {retry:()=>{if(doc.readyState==='complete')schedule();}};
}
