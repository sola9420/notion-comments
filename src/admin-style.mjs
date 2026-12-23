import {boardColors,boardIcon} from './home-board.mjs';

export const adminHeading=(title,production=true)=>`
<header><p class="brand">${boardIcon}GUESTBOOK${production?'':' · 隔離測試'}</p><h1>${title}</h1></header>`;

export const adminStyle=boardColors+`
#books section{padding:14px 0;border-top:1px solid var(--line);display:flex;align-items:center;gap:8px;flex-wrap:wrap}#books section a{flex-basis:100%}#books input:not([type=checkbox]){display:block;width:100%;min-width:0;border:1px solid var(--line);background:white;padding:8px;border-radius:7px;font:inherit;color:var(--text)}

*{box-sizing:border-box}
[hidden]{display:none!important}
body{
  --warning:#963e28;
  background:var(--bg);color:var(--text);font:15px/1.7 system-ui,-apple-system,"Segoe UI",sans-serif;
  margin:0 auto;max-width:780px;padding:28px 22px;overflow-wrap:anywhere;
  accent-color:var(--accent);
}
.brand{display:flex;align-items:center;gap:8px;letter-spacing:.12em;font-size:11px;color:var(--accent);margin:0 0 8px}
.brand svg{fill:#fff1b9;color:#967123;flex:none}
h1,h2{font-family:"Songti TC","Noto Serif TC","PMingLiU",serif;letter-spacing:.04em;line-height:1.5}
h1{font-size:25px;margin:0}
h2{font-size:19px;margin:22px 0 8px}
h3{font-size:15px;color:var(--ink)}
p{margin:6px 0}
a,summary{color:var(--accent);text-underline-offset:4px;text-decoration-color:var(--rule)}
a:hover{ text-decoration-color:currentColor }
button,#login-link{
  display:inline-block;font:inherit;font-size:14px;min-height:40px;max-width:100%;padding:7px 13px;
  border-radius:8px;border:1px solid var(--rule);background:transparent;color:var(--accent);
  margin:4px 6px 4px 0;cursor:pointer;overflow-wrap:anywhere;text-decoration:none;
}
button:hover,summary:hover{background:var(--soft)}
button.primary,#login-link{background:var(--gold);border-color:transparent;color:var(--ink);font-weight:600}
button.primary:hover,#login-link:hover{background:#efcc55}
button:disabled{opacity:.6;cursor:default}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
summary{cursor:pointer;padding:10px 2px;border-radius:6px}
summary::marker{color:var(--accent);font-size:.8em}
details[open]>summary{font-weight:600}
textarea,select,input:not([type=checkbox]){
  display:block;width:100%;min-width:0;font:inherit;color:var(--text);border:1px solid #e2ddcd;
  background:#fff;border-radius:8px;padding:9px 11px;margin:5px 0 8px;
}
textarea{resize:vertical;min-height:120px}
label{display:block;margin:10px 0}
input[type=checkbox]{width:17px;height:17px;vertical-align:middle;margin:0 6px 2px 0}
.muted,small,#sync,#history,#books p,#status,.login [role=status]{color:var(--muted);font-size:13px}
#status{margin:4px 0 10px}
#panel:not([hidden]){display:contents}
#panel>button:first-child{border-color:transparent;color:var(--muted)}
#settings{border-block:1px solid var(--line);margin:12px 0 0;padding:4px 0 12px}
#settings .check{color:var(--warning)}
#books h2:first-child{margin-top:14px}
#books details{margin-top:6px}
#books details p,#history p{border-top:1px solid var(--line);padding:6px 0;margin:0}
#panel>details{border-bottom:1px solid var(--line);padding:3px 0}
#sync:not(:empty){margin-top:18px;padding-left:13px;border-left:2px solid var(--rule)}
#sync a{font-size:14px}
#sync [role=alert],.danger,.danger>summary{color:var(--warning)}
button.danger{border-color:#ebcfc3}
.danger>summary:hover,button.danger:hover{background:#fff1eb}
.thread{border-bottom:1px solid var(--line);padding:12px 0;font-size:14px}
.thread>details>summary{color:#655024;font-size:15px;padding:10px 12px}
.thread:not(.reply)>details>summary{background:var(--wash);border-radius:9px}
.thread>details>summary:hover{background:var(--soft)}
.thread.reply{padding-left:14px;border-left:2px solid var(--rule);margin-left:12px}
.thread.reply>details>summary{padding-left:2px}
.thread .content{white-space:pre-wrap;margin:12px 0 6px;font-size:15px}
.thread .content+p{color:var(--muted);font-size:13px}
.thread details details{margin-top:8px}
.thread>a{font-size:13px}
#history{font-variant-numeric:tabular-nums}
#views{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}
#views button{display:inline-flex;align-items:center;justify-content:center;margin:0}
#views button[aria-pressed=true]{background:var(--soft);border-color:var(--gold);color:var(--ink);font-weight:600}
#trash svg{flex:none;margin-right:5px}
#trash-count{font-variant-numeric:tabular-nums;font-size:13px}
#list-state{color:var(--muted);font-size:13px;margin:10px 0}
#list-state:empty{display:none}
body.login,body:has(#login-link:not([hidden])){max-width:440px;padding-top:clamp(24px,12vh,100px)}
.login header,body:has(#login-link:not([hidden])) header{border-bottom:1px solid var(--rule);padding-bottom:14px;margin-bottom:16px}
@media(max-width:480px){
  body{padding:16px 12px;font-size:14px}
  h1{font-size:22px}h2{font-size:17px}
  button,#login-link,summary{min-height:44px}
  button,#login-link{padding:9px 10px}
  textarea,select,input:not([type=checkbox]){font-size:16px}
  .thread.reply{margin-left:4px;padding-left:9px}
}
@media(max-width:255px){
  body{padding-inline:6px}
  button,#login-link{width:100%;margin-inline:0;text-align:center;padding-inline:3px}
  .brand{letter-spacing:.04em;gap:4px}
}
`;
