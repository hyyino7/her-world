import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture} from './fixture.mjs';
import {footer, prepareMemory} from './policy-evidence.mjs';

for (const memory of [false,true]) test('Console 保存自述后重启逐字读回并拒绝旧版本保存' + (memory ? '（有记忆库）' : ''), async t => {
  const f = await fixture(t, {console:true, life:false, economy:false, memory});
  const records = f.host.records.forWorkspace('world');
  assert.ok(await records.awaitWriteReady());
  assert.equal(records.mode,memory ? 'bank' : 'file');
  const input = {workspaceId:'world'};
  const original = await f.settings('self', input);
  assert.equal(original.ok, true, original.error?.code);

  const text = '  合成自述：我把纸灯放在窗边。\n\n今晚再看一眼。\n';
  const written = await f.settings('self', {...input, expectedRevision:original.value.revision, text});
  assert.equal(written.ok, true, written.error?.code);
  assert.notEqual(written.value.revision, original.value.revision);
  assert.equal(readFileSync(join(f.repo,'.chatpet/self.md'),'utf8'),text);
  if (memory) assert.equal((await records.readBank({record:'self',key:'self'})).version,'1');

  await f.restart();
  const read = await f.settings('self', input);
  assert.equal(read.ok, true, read.error?.code);
  assert.equal(read.value.text, text);
  assert.equal(read.value.revision, written.value.revision);

  const stale = await f.settings('self', {...input, expectedRevision:original.value.revision, text:'合成旧表单'});
  assert.equal(stale.ok, false);
  assert.equal(stale.error?.code, 'STALE_REVISION');
});

test('Console 搜索同时找到当面原话和日记并返回命中处摘录', async t => {
  const f = await fixture(t, {console:true, policy:true, memory:true, life:false, economy:false});
  const face = await f.create('evidence-face');
  await prepareMemory(f, face);
  const query = '合成纸灯';
  const text = '我在当面提到' + query + '。';
  const input = {id:'face-line', role:'user', source:{kind:'user'}, content:[{type:'text', text}]};
  await f.end(await f.begin(face, input), 'completed', footer('当面记录'));

  const date = '2026-11-15';
  const before = '甲'.repeat(80), after = '乙'.repeat(180);
  const written = await f.host.records.forWorkspace('world').write({record:'diary', key:date,
    requestId:'search-diary', source:'owner', openDays:[date], bytes:Buffer.from(before + query + after)});
  assert.equal(written.status, 'written');
  assert.equal(written.exported, true);
  const result = await f.settings('lifeSearch', {workspaceId:'world', query, offset:0});
  assert.equal(result.ok, true, result.error?.code);
  assert.ok(result.value.dialogue.items.some(row => row.text === text && row.role === 'user'));
  assert.deepEqual(result.value.diaries, [{date, excerpt:before.slice(-50) + query + after.slice(0, 150 - query.length)}]);
});
