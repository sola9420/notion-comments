import {DatabaseSync} from 'node:sqlite';
export class D1 {
  constructor(){this.db=new DatabaseSync(':memory:');}
  prepare(sql){const db=this.db;const build=(args=[])=>({bind:(...values)=>build(values),first:async()=>db.prepare(sql).get(...args)||null,allSync:()=>({results:db.prepare(sql).all(...args)}),async all(){return this.allSync();},run:async()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}}),sync:()=>({meta:{changes:Number(db.prepare(sql).run(...args).changes)}})});return build();}
  // Keep SQLite's single connection inside one atomic batch even with concurrent requests.
  async batch(statements){this.db.exec('BEGIN');try{const values=statements.map(statement=>statement.allSync());this.db.exec('COMMIT');return values;}catch(error){this.db.exec('ROLLBACK');throw error;}}
}
