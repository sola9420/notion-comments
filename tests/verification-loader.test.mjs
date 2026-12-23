import test from 'node:test';
import assert from 'node:assert/strict';
import {readerVerificationLoader} from '../src/verification-loader.mjs';

function fixture(readyState='loading') {
  let next=0;const jobs=new Map(),events=new Map(),scripts=[],states=[];let rendered=0;
  const win={setTimeout(fn,delay){const id=++next;jobs.set(id,{fn,delay});return id;},clearTimeout(id){jobs.delete(id);},addEventListener(name,fn){events.set(name,fn);}};
  const doc={readyState,createElement(){return {remove(){this.removed=true;}};},head:{append(script){scripts.push(script);}}};
  const loader=readerVerificationLoader(win,doc,()=>rendered++,state=>states.push(state));
  const run=delay=>{for(const [id,job] of [...jobs])if(job.delay===delay){jobs.delete(id);job.fn();}};
  return {win,doc,loader,scripts,states,run,events,get rendered(){return rendered;}};
}
test('third-party script cannot delay the iframe load event, including its event handler',()=>{
  const f=fixture();assert.equal(f.scripts.length,0);
  f.doc.readyState='complete';f.events.get('load')();assert.equal(f.scripts.length,0);
  f.run(0);assert.equal(f.scripts.length,1);assert.deepEqual(f.states,['loading']);
});
test('already-loaded document still defers injection until a later task',()=>{
  const f=fixture('complete');assert.equal(f.scripts.length,0);f.run(0);assert.equal(f.scripts.length,1);
});
test('stalled provider stops waiting and retry ignores a late response from the old request',()=>{
  const f=fixture('complete');f.run(0);const old=f.scripts[0];
  f.run(12000);assert.equal(old.removed,true);assert.equal(f.states.at(-1),'failed');
  f.loader.retry();f.loader.retry();f.run(0);assert.equal(f.scripts.length,2);
  f.win.turnstile={};old.onload();assert.equal(f.rendered,0);
  f.scripts[1].onload();assert.equal(f.rendered,1);assert.equal(f.states.at(-1),'ready');
  f.run(12000);assert.equal(f.states.at(-1),'ready');
});
test('script errors and missing API expose retry instead of leaving a permanent loading state',()=>{
  for(const event of ['onerror','onload']){const f=fixture('complete');f.run(0);f.scripts[0][event]();assert.equal(f.states.at(-1),'failed');assert.equal(f.rendered,0);}
});
test('duplicate ready callbacks and retries never render multiple widgets',()=>{
  const f=fixture('complete');f.run(0);f.win.turnstile={};f.scripts[0].onload();f.scripts[0].onload();f.loader.retry();f.run(0);assert.equal(f.scripts.length,1);assert.equal(f.rendered,1);
});
