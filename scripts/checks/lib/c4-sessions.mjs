import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {reply} from './c4-fixture.mjs';

const picture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNo+A8AAgIBgG5WixMAAAAASUVORK5CYII=';

export async function rawLog(p, id) {
  const reader = await p.ctx.sessionPersistence.open(id, 'read');
  try {
    assert.equal(reader.header.id, id);
    const {events} = await reader.read();
    const preset = events.findLast(e => e.type === 'agent-preset/selected')?.data.agentPreset ?? reader.header.agentPreset;
    assert.ok(typeof preset === 'string' && preset);
    return {events, preset};
  } finally { await reader.close(); }
}
export async function matchingInputs(p, matches) {
  const inputs = [];
  for (const sessionId of p.sessionIds()) {
    const {events} = await rawLog(p, sessionId);
    for (const event of events)
      if (event.type === 'user/message' && matches(event.data)) inputs.push({sessionId, messageId:event.data.id});
  }
  return inputs;
}

export async function checkMissing(p, newSessions, check) {
  for (const {id, preset, replies, checkpoint} of newSessions) {
    await check('raw-log.' + id, async () => {
      const raw = await rawLog(p, id);
      assert.equal(raw.preset, preset);
      for (const answer of replies) assert.ok(hasReply(raw.events, answer));
      if (checkpoint) {
        const event = raw.events.find(e => e.seq === checkpoint.seq);
        assert.equal(event?.type, 'compaction/summary');
        assert.deepEqual(event.data.summary.map(part => part.text), [checkpoint.text]);
      }
    });
    await check('cold-resume.' + id, async () => {
      assert.ok(!p.ctx.agents.get(id), 'expected-cold-agent');
      let message;
      await assert.rejects(p.ctx.agentPresets.resolve(preset), error => {
        message = error.message;
        return error.code === 'agent-preset/not-found' && message.includes(preset);
      });
      const result = await p.ctx.sessionController.resolveAgent(id);
      assert.ok(!result.agent && result.error?.message.includes(message), 'unexpected-cold-resume-result');
    });
  }
}
function hasReply(events, expected) {
  return events.some(e => e.type === 'assistant/message' && e.data.message.content.some(b => b.text === expected));
}
export async function turn(p, label, agent, submit) {
  const text = reply + '_' + label;
  const first = p.streams.length;
  p.trace.step.id = label;
  p.trace.reply = () => ({text});
  await submit(text);
  // Room selects its own agent. Identify the actual target of its script-model request.
  if (!agent) {
    const ids = new Set(p.streams.slice(first).filter(s => !s.purpose && s.step === label).map(s => s.session));
    assert.equal(ids.size, 1);
    agent = p.ctx.agents.get([...ids][0]);
  }
  await agent.whenIdle();
  assert.ok(await p.ctx.sessions.flush(agent.session));
  const {events} = await rawLog(p, agent.id);
  const answer = events.findLast(e => e.type === 'assistant/message' && e.data.message.content.some(b => b.text === text));
  assert.ok(answer && events.some(e => e.type === 'turn/end' && e.data.turn === answer.data.turn && e.data.reason.kind === 'completed'));
  const start = events.findIndex(e => e.type === 'turn/start' && e.data.turn === answer.data.turn);
  const source = label.endsWith('_television') ? 'chatpet-room-tv' : 'user';
  assert.ok(start >= 0 && events.slice(start, events.indexOf(answer)).some(e => e.type === 'user/message' && e.data.source.kind === source));
  assert.ok(p.streams.slice(first).some(s => s.ended && s.session === agent.id && s.httpAttempt > 0));
  return agent.id;
}
export async function talk(p, label, agent, input = 'SYNTHETIC_C4_INPUT_' + label) {
  const {createUserMessage} = await p.load('dsh-llm');
  return turn(p, label, agent, () => agent.followup(createUserMessage({source:{kind:'user'},
    content:[{type:'text', text:input}]})));
}
export async function entries(p, phase, expected, check) {
  const ids = {}, ws = p.workspace.id, ctx = p.ctx;
  const actions = {
    home:async label => {
      const {resolveCompanionHome} = await p.fromPackage('core/companion-foundation.js');
      return talk(p, label, await resolveCompanionHome(ctx, p.host));
    },
    room:label => room(label, 'roomChat', {text:'SYNTHETIC_C4_ROOM_' + phase}),
    television:label => room(label, 'roomTelevision', {image:picture}),
    desktop:async label => {
      const {sessionId} = await ctx.petDesktop.chat.run('open', {workspaceId:ws});
      const agent = ctx.agents.get(sessionId);
      assert.ok(agent);
      return turn(p, label, agent, () => ctx.petDesktop.chat.run('send', {sessionId, workspaceId:ws,
        requestId:randomUUID(), text:'SYNTHETIC_C4_DESKTOP_' + phase}));
    },
  };
  function room(label, endpoint, data) {
    return turn(p, label, null, async text => {
      const result = await ctx.petRoom.request(ws, endpoint, data, randomUUID(), AbortSignal.timeout(60000));
      assert.equal(result.reply, text);
    });
  }
  for (const [entry, act] of Object.entries(actions)) {
    await check(entry, async () => {
      ids[entry] = await act(phase + '_' + entry);
      assert.ok(ids[entry]);
      if (expected) {
        assert.equal(ids[entry], expected[entry]);
        const {events} = await rawLog(p, ids[entry]);
        const previous = phase === 'downgrade' ? 'baseline' : 'candidate';
        assert.ok(hasReply(events, reply + '_' + previous + '_' + entry), 'previous-turn-lost');
      }
      if (entry === 'television') assert.equal(ids.television, ids.room);
    });
  }
  assert.equal(new Set(Object.values(ids)).size, 3);
  return ids;
}
export async function discover(p, state, ids) {
  const newIds = p.sessionIds().filter(id => !state.baselineList.includes(id));
  const added = p.presets.filter(id => !state.baselinePresets.includes(id));
  const expected = ['chatpet-companion-life', 'chatpet-companion-face'];
  if (!added.length) {
    assert.deepEqual(ids, state.old);
    assert.deepEqual(newIds, []);
    if (expected.every(id => !p.presets.includes(id))) return [];
    assert.ok(expected.every(id => state.baselinePresets.includes(id) && p.presets.includes(id)), 'SHARED_PRESET_MISMATCH');
  } else {
    assert.deepEqual(new Set(added), new Set(expected), 'partial-companion-preset-roster');
    assert.deepEqual(new Set(newIds), new Set(Object.values(ids)));
  }
  const records = [];
  for (const id of new Set(Object.values(ids))) {
    const {preset, events} = await rawLog(p, id);
    const replies = Object.keys(ids).filter(key => ids[key] === id).map(key => reply + '_candidate_' + key);
    assert.equal(preset, id === ids.home ? 'chatpet-companion-life' : 'chatpet-companion-face');
    assert.ok(replies.every(text => hasReply(events, text)));
    records.push({id, preset, replies});
  }
  return records;
}
