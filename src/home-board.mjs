import {site} from './site.mjs';
// One movable embed. Neither the block ID nor the position is the discussion key.
export const homeId=site.homeId;
export const boardColors=`
:root{color-scheme:light;--bg:${site.background};--text:#393830;--muted:#716d60;--accent:${site.accent};
  --on-accent:#fff;--line:#ebe6d8;--soft:#fff7da;--gold:${site.button};--ink:#483b1a;
  --wash:rgba(250,218,104,.19);--rule:#ebdba2}
`;
const readerPalette=boardColors+`
#form input:not([type=checkbox]),#form textarea,dialog textarea,dialog select{background:#fff;border-color:#e2ddcd;color:var(--text);border-radius:8px}
#form ::placeholder{color:var(--muted);opacity:1}
button:focus-visible,summary:focus-visible{outline:2px solid var(--ink);outline-offset:1px}
#send{background:var(--gold);color:var(--ink);border-color:transparent}
#send:hover:not(:disabled){background:#efcc55}
#send:disabled{background:#f9edbd;color:#716336;opacity:1}
`;

// Paint into the existing gutters without changing novel text wrapping or spacing.
export const novelStyle=readerPalette+`
#storage-note>span{display:block;font-size:10px;text-align:center}
.thread>.comment{position:relative;isolation:isolate}
.thread>.comment::before{content:"";position:absolute;inset:-8px -10px 0;z-index:-1;pointer-events:none;background:var(--wash);border-radius:9px}
.spoiler .thread>.comment::before{inset-inline:-6px}
@media(max-width:480px){.thread>.comment::before{inset-inline:-7px}}
@media(max-width:255px){#comments .thread>.comment::before{inset-inline:-3px}}
@media(max-width:190px){#comments .thread>.comment::before{inset-inline:-1px}}
.thread,.replies,.reply,.spoiler{background:transparent}
.replies{border-left-color:var(--rule)}
.meta strong{color:#655024}
.owner{background:transparent;box-shadow:inset 0 0 0 1px var(--rule);border-radius:5px}
button{color:var(--accent);border-color:transparent;background:transparent}
.actions button:hover{color:var(--accent);text-decoration:underline}
#clear-draft{color:var(--muted)}
button.primary{background:var(--gold);color:var(--ink);border-color:transparent;border-radius:8px}
button.primary:hover:not(:disabled){background:#efcc55}
`;
export const homeStyle=readerPalette+`
body{padding:0;line-height:1.5;height:100vh;height:100dvh;display:flex;flex-direction:column;
  border:1px solid var(--line);border-radius:12px;overflow:hidden;--tint:var(--soft)}
.mast{padding:10px 13px 11px;border-bottom:1px solid var(--line);background:transparent;flex:none}
.mast h1{font:700 19px/1.5 "Songti TC","Noto Serif TC","PMingLiU",serif;letter-spacing:.05em;margin:0;display:flex;align-items:center;gap:8px}
.mast svg{color:#967123;flex:none}
.mast h1 svg{fill:#fff1b9}
.mast>div{display:flex;align-items:center;justify-content:space-between;gap:4px}
.mast .subtitle{font-size:12px;line-height:1.55;margin:1px 0 0}
#reload,.actions button,#clear-draft,.more,#cancel-reply{background:transparent;color:var(--accent);border:0;min-height:30px;width:auto;margin:0;padding:3px;font-size:12px}
#reload{display:flex;align-items:center;justify-content:center;min-width:32px}
#reload:hover,.actions button:hover,#clear-draft:hover,.more:hover{background:var(--tint)}
#stream{min-height:0;overflow:auto;flex:1;overflow-anchor:none;padding:0 9px 8px;scroll-padding:8px;scrollbar-width:thin;scrollbar-color:#dfd2a6 transparent}
#stream:focus-visible{outline:2px solid var(--accent);outline-offset:-3px}
#stream .thread{padding:0;border:0;margin-top:9px;background:transparent}
#stream .thread>.comment{background:var(--wash);border-radius:9px;padding:9px 10px 3px}
#stream strong{color:#655024;font-weight:600}
#stream .owner{color:var(--accent);background:transparent;border:1px solid var(--rule);border-radius:5px;padding:0 5px}
#stream .meta{gap:3px 6px;font-size:11px}
#stream time{width:auto;font-size:11px;margin-left:auto}
#stream .identity{font-size:10px}
#stream .content{font-size:14px;line-height:1.68;margin:4px 0 0}
#stream .actions{display:flex;gap:10px}
#stream .actions button{color:var(--muted);min-height:30px;padding:3px 2px}
#stream .actions button:hover{color:var(--accent);text-decoration:underline}
#stream .replies,#stream .reply,#stream .spoiler{background:transparent}
#stream .reply{padding:2px 1px 0}
#stream .reply+.reply{margin-top:6px}
#stream .replies{margin:9px 2px 0 13px;padding-left:11px;border-left:2px solid var(--rule)}
#stream .replies:empty{display:none}
#stream .spoiler{padding:0;margin:8px 0 0;border:0}
#stream .spoiler summary{padding:6px 3px;font-size:12px}
#stream .spoiler .thread{margin-top:2px}
#stream .empty{font-size:13px;margin:0;padding:15px 0}
#comments:has(.empty){min-height:100%;display:grid;place-items:center}
#comments .empty::before{content:"";display:block;margin:0 auto 10px;width:38px;height:33px;background:var(--tint);border-radius:14px 14px 14px 3px;
  background-image:radial-gradient(circle at 30% 50%,var(--accent) 1.5px,transparent 2px),radial-gradient(circle at center,var(--accent) 1.5px,transparent 2px),radial-gradient(circle at 70% 50%,var(--accent) 1.5px,transparent 2px)}
.composer{flex:none;padding:10px 11px 8px;max-height:65%;overflow:auto;border-top:1px solid var(--line);background:transparent}
.composer #clear-draft,.composer #availability,.composer .field-count,.composer .muted{color:var(--muted)}
.composer #send{font-weight:600}
.composer #send:disabled{font-weight:500}
.composer .form-actions{gap:10px}
#form input:not([type=checkbox]),#form textarea{display:block;min-width:0;font-size:16px;padding:6px 8px;line-height:1.4}
#form #nickname{height:34px}
#nickname-count:empty,#notice:empty,#verification-status:empty,#storage-note:empty{display:none}
#form #content{min-height:52px;height:60px;resize:none;margin-top:6px}
#form .check{display:flex;gap:5px;min-height:32px;font-size:12px;margin:0}
.check input{margin:0}
.options,.composer .form-actions{display:flex;justify-content:space-between;align-items:center;gap:4px;flex-wrap:wrap;margin:0}
#form .field-count{font-size:11px;margin:0}
#form .primary{flex:auto;min-height:36px;font-size:14px;border-radius:8px;padding:5px 12px}
#form .reply-banner{padding:3px 6px;margin:0 0 5px}
#availability,#notice,#storage-note,#verification-status{font-size:12px;padding:0;min-height:0;margin:3px 0}
#availability.open{font-size:10px;text-align:center;margin:5px 0 0}
#verification,#report-verification{overflow-x:auto}
.more{margin:auto}
@media(max-height:400px){.mast .subtitle{display:none}.mast{padding-block:3px}.composer{padding-block:4px}}
@media(max-width:255px){#stream .thread>.comment{padding-inline:7px}#stream .replies{margin-left:7px;padding-left:8px}.composer .form-actions{gap:4px}}
@media(max-width:210px){.mast,#stream,.composer{padding-inline:5px}.mast h1{font-size:15px}.mast h1 svg{display:none}}
`;
export const boardIcon=`<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 19V8a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5H9l-6 3z"/><path d="M8 11h.1m4 0h.1m4 0h.1"/></svg>`;
export const ownerTools='<button type="button" id="owner-login" hidden>站主登入</button><button type="button" id="owner-leave" hidden>切回讀者</button><a id="owner-fallback" href="#" target="_blank" rel="noopener noreferrer" hidden>新分頁開啟留言板</a>';
export const ownerLabel='<div id="owner-label" hidden><strong>' + site.ownerName + '</strong><span class="owner">站主</span><span id="owner-state"></span></div>';
export const homeHeader=`<header class="mast"><div><h1 id="reader-heading" tabindex="-1">${boardIcon}${site.chatTitle}</h1>
${ownerTools}
<button id="reload" type="button" aria-label="重新載入" title="重新載入"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10a8.2 8.2 0 1 0-1 7M20 4v6h-6"/></svg></button></div>
<p id="subtitle" class="subtitle" hidden>有什麼想說的、想推薦的，都可以留在這裡～</p></header>
<section id="stream" tabindex="0" aria-label="大家的留言"><button type="button" class="more" id="more" hidden>載入較早的留言 ↑</button><div id="comments"></div></section>
<footer class="composer"><form id="form" hidden><fieldset id="fields" disabled>
<div id="reply-banner" class="reply-banner" hidden>回覆 <span id="reply-name"></span><button id="cancel-reply" type="button">取消回覆</button></div><input id="reply-target" type="hidden">
${ownerLabel}<div id="guest-fields"><input id="nickname" name="nickname" aria-label="暱稱（選填）" autocomplete="nickname" placeholder="暱稱（選填）" aria-describedby="nickname-count"><p id="nickname-count" class="field-count"></p></div>
<textarea id="content" aria-label="你的留言" name="content" rows="2" required placeholder="你的留言…" aria-describedby="content-count"></textarea>
<div class="options"><label class="check"><input id="spoiler" type="checkbox">含劇透</label><p id="content-count" class="field-count"></p></div>
<div id="verification"></div><p id="verification-status" class="muted" role="status"></p><button id="retry-verification" type="button" hidden>重試驗證</button>
<div class="form-actions"><button id="clear-draft" type="button">清除草稿</button><button id="send" class="primary" type="submit" disabled>送出留言</button></div>
</fieldset></form><button id="check-pending" type="button" hidden>確認上次投稿結果</button><p id="notice" class="notice" role="status"></p><p id="storage-note" class="muted"></p><p id="availability" class="availability" role="status">正在確認留言區…</p></footer>`;
