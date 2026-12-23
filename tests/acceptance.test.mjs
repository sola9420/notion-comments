import test from 'node:test';
import assert from 'node:assert/strict';
import {Script} from 'node:vm';
import {readerNeedsPause,readerHtml,readerAdminHtml} from '../src/reader-ui.mjs';

test('both generated clients parse with the same inline source used in the Worker',()=>{
  for(const html of [readerHtml,readerAdminHtml])new Script(html.split('<script>')[1].split('</script>')[0]);
});
test('network errors, malformed replies and unavailable service suspend the visible reader',()=>{
  for(const err of [new TypeError('offline'),new SyntaxError('invalid JSON'),new Error('timeout'),{status:502},{status:503},{status:404,code:'unknown_book'}])assert.ok(readerNeedsPause(err));
  for(const status of [400,403,409,429])assert.equal(readerNeedsPause({status}),false);
});
