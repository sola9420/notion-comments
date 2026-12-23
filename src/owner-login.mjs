// Shared by the management login and the embedded composer. The frame that
// starts the flow also finishes it, so the session belongs to that partition.
export async function ownerLogin(message){
  const encode=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
  const post=(route,body)=>fetch('/p2/api/auth/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
  const popup=window.open('/p2/bridge','_blank','popup,width=560,height=720');
  if(!popup)throw Error('請允許開啟登入視窗後再試。');
  const verifier=encode(crypto.getRandomValues(new Uint8Array(32)));
  let ticket,ready=false;
  const send=()=>{if(ready&&ticket)popup.postMessage({type:'guestbook-login-init',ticket,verifier},location.origin);};
  const receive=e=>{if(e.source===popup&&e.origin===location.origin&&e.data?.type==='guestbook-login-ready'){ready=true;send();}};
  window.addEventListener('message',receive);
  try{
    message.textContent='請在登入視窗完成站主驗證。';
    const challenge=encode(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
    const start=await post('start',{challenge});if(!start.ok)throw Error();
    ticket=(await start.json()).ticket;send();
    let closedOnce=false;
    for(let i=0;i<150;i++){
      await new Promise(resolve=>setTimeout(resolve,2000));
      const result=await post('finish',{ticket,verifier});
      if(result.ok)return;
      if(result.status!==425||(!ready&&i>=6)||closedOnce)break;
      closedOnce=popup.closed;
    }
    throw Error();
  }catch{
    popup.close();throw Error('登入未完成，請重試。');
  }finally{window.removeEventListener('message',receive);}
}
