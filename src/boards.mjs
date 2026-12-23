import {authHash} from './auth-core.mjs';
import {readerUuid} from './reader-core.mjs';
import {ManagementError} from './management.mjs';
import {homeId} from './home-board.mjs';

export async function boardAction(env,body,actor){
  const db=env.P2_DB;
  const {operationId:id,mode}=body;
  if(!env.lite||!readerUuid(id)||!['create','visible'].includes(mode))throw new ManagementError('invalid_board_action');
  const create=mode==='create',target=create?id:body.target;
  if(!readerUuid(target))throw new ManagementError('invalid_board');
  const title=typeof body.title==='string'?body.title.trim():'';
  if(create&&(!title||title.length>80||/[\x00-\x1f]/.test(title)||target===homeId))throw new ManagementError('invalid_board_title');
  if(!create&&(typeof body.visible!=='boolean'||!await db.prepare('SELECT 1 FROM reader_books WHERE book_id=?').bind(target).first()))throw new ManagementError('invalid_board');
  const value=Number(create||body.visible);
  const field=create?'board_create':'board_visible';
  const digest=await authHash(JSON.stringify({field,target,value,title:create?title:null}));
  const existing=await db.prepare('SELECT field,target,value,digest FROM reader_ops WHERE id=?').bind(id).first();
  if(existing){
    if(existing.field!==field||existing.target!==target||existing.value!==value||existing.digest!==digest)throw new ManagementError('request_id_conflict',409);
    return {id:target,duplicate:true};
  }
  await db.batch([
    db.prepare("INSERT INTO reader_ops(id,field,target,value,digest,actor,source,created_at) VALUES(?,?,?,?,?,?,'admin',?)").bind(id,field,target,value,digest,actor.email,Date.now()),
    create?db.prepare('INSERT INTO reader_books(book_id,title,enabled) VALUES(?,?,1)').bind(id,title):
      db.prepare('UPDATE reader_books SET visible=? WHERE book_id=?').bind(value,target)
  ]);
  return {id:target};
}
