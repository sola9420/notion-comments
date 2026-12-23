import {bindings,confirmStorage} from './release.mjs';
import {readerTables} from './reader-worker.mjs';
import {ownerAuthTables} from './owner-auth.mjs';
import {managementTables} from './management.mjs';
import {archiveTables} from './recovery.mjs';

// One-time initializer. No public URL endpoint or Notion writes.
// Use only with two empty D1 databases. An existing application table aborts preparation.
export async function prepareEmpty(raw){
  const env=bindings(raw),r=env.release;
  const pairs=[[env.P2_DB,'comments'],[env.READER_BACKUP,'backup']];
  for(const [db] of pairs){
    const table=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' LIMIT 1").first();
    if(table)throw Error('nonempty_database');
  }
  await readerTables(env.P2_DB);
  await managementTables(env.P2_DB);
  await ownerAuthTables(env.P2_DB);
  await archiveTables(env.READER_BACKUP);
  if(env.lite){
    await env.P2_DB.batch([
      env.P2_DB.prepare('ALTER TABLE reader_books ADD COLUMN visible INTEGER NOT NULL DEFAULT 1'),
      env.P2_DB.prepare("INSERT INTO reader_books(book_id,title,enabled) VALUES(?,'首頁留言板',1)").bind(r.home)
    ]);
  }else{
  if(env.HOME_NOTION_TOKEN)await env.P2_DB.prepare("INSERT INTO reader_books(book_id,title,enabled) VALUES(?,'首頁留言板',1)").bind(r.home).run();
  const catalog={database:r.database,source:r.source,layout:{template:r.template,checked:true}};
  const config={databaseId:r.managementDatabase,dataSourceId:r.managementSource,origin:r.origin};
  await env.P2_DB.batch([
    env.P2_DB.prepare("UPDATE reader_settings SET paused=1 WHERE id='global'"),
    env.P2_DB.prepare("INSERT INTO reader_management VALUES('config',?)").bind(JSON.stringify(config)),
    env.P2_DB.prepare("INSERT INTO reader_management VALUES('catalog',?)").bind(JSON.stringify(catalog))
  ]);
  }
  for(const [db,role] of pairs)await db.batch([
    db.prepare('CREATE TABLE release_scope (origin TEXT PRIMARY KEY,role TEXT NOT NULL,scope TEXT NOT NULL)'),
    db.prepare('INSERT INTO release_scope VALUES(?,?,?)').bind(r.origin,role,JSON.stringify(r))
  ]);
  await confirmStorage(env);
}
