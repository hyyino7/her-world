import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {until} from './fixture.mjs';

export function interactionFacts(events) {
  return events.flatMap(event => {
    if (event.type !== 'user/message') return [];
    const {source} = event.data;
    if (source?.kind !== 'runtime-context' || source.form !== 'snapshot') return [];
    return source.sections
      .filter(section => section.name === 'chatpet.interactions')
      .flatMap(section => JSON.parse(section.text).facts);
  });
}

export async function confirmBodyFact(f, fact) {
  await f.end(await f.begin());
  const events = JSON.parse(readFileSync(f.logFile('home'), 'utf8'));
  assert.ok(interactionFacts(events).some(row => row.id === fact.id), '原生日志包含被确认的原事实');
  await until(async () => !(await f.body.pendingFacts('world')).length);
}

export async function recallBodyFactAcrossRestart(f, fact) {
  const {summary} = fact.result;
  assert.ok(summary.trim().length > 0, '待召回的原事实摘要非空');
  const assertRecall = async (active, label) => {
    assert.ok(active.injections.every(message => message.source.kind !== 'chatpet-recall'
      || message.content.every(part => part.type !== 'text' || !part.text.includes(summary))),
    label+'：开场只携带已确认的对话，真实互动须主动查询');
    const result = await f.tool(active, 'pet_memory_recall', {query:summary});
    assert.ok(result.includes(summary), label+'：主动回想返回原事实摘要');
  };
  const ownerB = await f.begin('owner-b', {
    id:'recall-question', role:'user', source:{kind:'user'}, content:[{type:'text', text:'What just happened?'}],
  });
  await assertRecall(ownerB, '重启前 B 会话');
  const events = f.agent('owner-b').session.snapshotEvents();
  const question = events.find(event => event.type === 'user/message' && event.data.id === 'recall-question');
  assert.ok(!question.data.content[0].text.includes(fact.id));
  assert.ok(!interactionFacts(events).some(row => row.id === fact.id), 'B 不从待送达事实重复读取');
  await f.end(ownerB);
  await f.restart();
  assert.deepEqual(await f.body.pendingFacts('world'), []);
  assert.deepEqual(await f.body.readFacts('world', [fact.id]), [fact]);
  const afterRestart = await f.begin('owner-b', {
    id:'recall-after-restart', role:'user', source:{kind:'user'}, content:[{type:'text', text:'What just happened?'}],
  });
  await assertRecall(afterRestart, '重启后 B 会话');
  await f.end(afterRestart);
}
