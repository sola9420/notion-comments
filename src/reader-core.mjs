import {site} from './site.mjs';
import {homeId} from './home-board.mjs';
export const readerTestParent='f0000000-0000-4000-8000-000000000012';
export const readerTestTitles=['讀者留言｜隔離測試 A','讀者留言｜隔離測試 B'];
export const readerTestSitekey='1x00000000000000000000AA';
export const readerTestSecret='1x0000000000000000000000000000000AA';
const readerSegmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter('zh-Hant',{granularity:'grapheme'}):null;
export const readerLength=text=>readerSegmenter?[...readerSegmenter.segment(text)].length:[...text].length;
export function readerBook(value) {
  if(typeof value!=='string')return null;
  const hex=value.replaceAll('-','').toLowerCase();
  if(!/^[a-f0-9]{32}$/.test(hex))return null;
  return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
}
export const readerUuid=value=>typeof value==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
export const readerIdentity=value=>typeof value==='string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export function readerDraft(body) {
  if(!body || typeof body!=='object' || !readerUuid(body.postId) || typeof body.content!=='string' || typeof body.nickname!=='string' || typeof body.spoiler!=='boolean')throw new Error('invalid_submission');
  const nickname=body.nickname.normalize('NFC').trim();
  const content=body.content.replace(/\r\n?/g,'\n').normalize('NFC').trim();
  if(!content || readerLength(content)>1000 || readerLength(nickname)>30 || /[\r\n\t\u0000-\u001f\u007f]/u.test(nickname) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(content))throw new Error('invalid_length_or_text');
  const reserved=nickname.normalize('NFKC').replace(/[\p{White_Space}\p{P}\p{S}\p{Cf}]/gu,'').toLowerCase();
  if([site.ownerName.normalize('NFKC').replace(/[\p{White_Space}\p{P}\p{S}\p{Cf}]/gu,'').toLowerCase(),'站主','管理員','admin','administrator','owner'].includes(reserved))throw new Error('reserved_nickname');
  if(body.replyToId!==null && body.replyToId!==undefined && !readerUuid(body.replyToId))throw new Error('invalid_reply_target');
  return {postId:body.postId.toLowerCase(),nickname:nickname||'匿名讀者',content,spoiler:body.spoiler,replyToId:body.replyToId?.toLowerCase() || null};
}
export function readerPublic(row,target) {
  const removed=Boolean(row.deleted || row.purged);
  return {id:row.id,sequence:row.seq,parentId:row.parent_id,replyToId:row.reply_to_id,
    replyToName:row.reply_to_id?(target?.deleted || target?.purged?'已移除的留言':target?.nickname||'已移除的留言'):null,
    nickname:removed?'已移除的留言':row.nickname,content:removed?'此留言已由管理員移除':row.content,
    identity:removed?null:row.display_id,createdAt:row.created_at,spoiler:Boolean(row.spoiler),deleted:removed,
    owner:row.owner===1,edited:Boolean(row.edited_at),replyCount:Number(row.reply_count||0)};
}
// Additional books must have been registered by the catalog for this activation.
export async function registeredBook(env,id){
  if(env.lite||!env.release||id===env.release.pilot)return true;
  if(id===homeId)return !!env.HOME_NOTION_TOKEN;
  if(!env.newBooksFrom||!readerUuid(id))return false;
  return !!await env.P2_DB.prepare('SELECT 1 FROM reader_management WHERE key=? AND value=?')
    .bind('enrolled:'+id,JSON.stringify([env.release.source,env.newBooksFrom])).first();
}
export async function readerPublication(bookId,token,fetcher=fetch,scope=null) {
  if(!token)return {allowed:false,state:'unknown'};
  let response;
  try {
    response=await fetcher('https://api.notion.com/v1/pages/'+bookId,{headers:{Authorization:'Bearer '+token,'Notion-Version':'2026-12-01','Cache-Control':'no-cache'},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(8000)});
  }catch{return {allowed:false,state:'unknown',transient:true};}
  if(!response?.ok)return {allowed:false,state:'unknown',transient:response?.status>=500&&!response.headers?.has('Retry-After')};
  try {
    const page=await response.json();
    if(page.object!=='page' || readerBook(page.id)!==bookId || typeof page.in_trash!=='boolean')return {allowed:false,state:'unknown'};
    if(page.in_trash || page.archived===true || page.public_url===null)return {allowed:false,state:'unpublished'};
    if(typeof page.public_url!=='string' || new URL(page.public_url).protocol!=='https:')return {allowed:false,state:'unknown'};
    if(scope){
      const publicUrl=new URL(page.public_url);
      if(bookId===homeId){
        // Notion now returns in_trash without the legacy archived flag.
        if(publicUrl.origin!==scope.publicOrigin||publicUrl.username||publicUrl.password||
          page.parent?.type!=='workspace'||page.parent.workspace!==true||
          page.parent.data_source_id||page.parent.database_id)return {allowed:false,state:'unknown'};
        return {allowed:true,state:'published',enabled:true};
      }
      if(publicUrl.origin!==scope.publicOrigin||publicUrl.username||publicUrl.password||page.parent?.data_source_id!==scope.source||
         typeof page.properties?.開放留言?.checkbox!=='boolean')return {allowed:false,state:'unknown'};
      return {allowed:true,state:'published',enabled:page.properties.開放留言.checkbox};
    }
    return {allowed:true,state:'published'};
  }catch{return {allowed:false,state:'unknown'};}
}
