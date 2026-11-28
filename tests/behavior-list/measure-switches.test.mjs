import test from 'node:test';
import assert from 'node:assert/strict';
import {Session, SessionId} from '@deepseek-ai/dsh-session';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {measureSwitches} from '../../dist/src/core/native/measure.js';
import {WorldRecall} from '../../dist/src/core/native/recall.js';
import {retireDynamicContext, ENVIRONMENT_CONTEXT} from '../../dist/src/core/native/prompt.js';
import {comparePosts} from '../../scripts/measure/lib/byte-compare.mjs';

test('未启用测量时，请求保留本轮召回并退休旧召回和旧状态', () => {
  for (const env of [{}, {CHATPET_MEASURE_OFF: ''}]) {
    const flags = measureSwitches(env), recall = new WorldRecall();
    const session = Session.create(SessionId('SYNTHETIC_home'));
    const append = message => session.append('user/message', message, {surfaceOp: 'append'});
    for (const [i, text] of ['SYNTHETIC_first', 'SYNTHETIC_second'].entries()) {
      recall.refresh(session, 'SYNTHETIC_bank', true);
      append(recall.prepare(session, text));
      if (!i) append(createUserMessage({source: {kind: 'runtime-context', form: 'snapshot',
        sections: [{name: ENVIRONMENT_CONTEXT, text}]}, content: [{type: 'text', text}]}));
      if (!flags.has('retire')) retireDynamicContext({session}, i + 1, 1);
      recall.request(session, i + 1, 1, true, flags.has('recall'));
    }
    const messages = session.surface.nodes.map(n => session.deriveEventMessage(session.eventAt(n)))
      .filter(m => m?.role === 'user').map(({role, content}) => ({role, content}));
    assert.equal(JSON.stringify(messages), '[{"role":"user","content":[{"type":"text","text":"SYNTHETIC_second"}]}]');
  }
});

test('逐字对比拒绝序列缺项、重复键、JSON 重排及空捕获', () => {
  const post = body => ({step:'qq', attempt:1, session:'home', request:1, httpAttempt:1, raw:Buffer.from(body).toString('base64')});
  const a = post('{"a":1,"b":2}'), b = post('{"b":2,"a":1}');
  assert.equal(comparePosts([a],[{...a}]), 1);
  for (const [x,y] of [[[a],[b]], [[a],[]], [[a],[a,a]], [[],[]]]) assert.throws(() => comparePosts(x,y));
});
