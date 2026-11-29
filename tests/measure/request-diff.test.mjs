import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {difference, report} from '../../scripts/measure/request-diff.mjs';
const [a,b,c] = JSON.parse(readFileSync(new URL('../../scripts/measure/fixtures/requests.json',import.meta.url)));
test('区分正常追加、工具撤销、请求截短和扩展字段变化', () => {
  assert.equal(difference(a,a).kind,'same');
  assert.equal(difference(a,b).kind,'append');
  assert.equal(difference(b,c).after,'messages[0].content[1].tool_removal');
  assert.equal(difference(b,a).kind,'rewrite');
  assert.equal(difference(a,{...a,thinking:{type:'enabled'}}).after,'thinking');
  assert.equal(difference(a,{...a,system:'new'}).before,'system');
  assert.equal(difference(a,{...a,tools:[{name:'other'}]}).before,'tools[0]');
});
test('按逻辑步骤对齐，某组额外的请求不移动之后的步骤', () => {
  const post = (step,body) => ({step,attempt:1,session:'home',request:1,httpAttempt:1,raw:Buffer.from(JSON.stringify(body)).toString('base64')});
  const rows = report([post('one',a),post('two',b)],[post('extra',a),post('two',c)]);
  assert.deepEqual(rows.byStep.map(r=>r.kind),['added-request','rewrite','missing-request']);
});
