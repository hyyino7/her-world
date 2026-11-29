import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {probePort} from './confinement.mjs';
import {fixtureClock} from './clock.mjs';

assert.ok(process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1');
const repo = fileURLToPath(new URL('../../../',import.meta.url)), root = process.cwd(), dir = dirname(root);
const config = JSON.parse(readFileSync(join(dir,'input.json')));
if (config.probe) {
  const probe = await probePort(config.probe);
  // Write the failed qualification too, before loading any model adapter.
  writeFileSync(join(dir,'probe.json'),JSON.stringify(probe));
  assert.ok(probe.denied,'无关回环端口没有被系统拒绝 '+probe.code);
}
const sequence = JSON.parse(readFileSync(new URL('../sequence.json',import.meta.url)));
const setTime = fixtureClock(dir,sequence.days[0]);
const state = {id:config.id, fake:config.fake, blocked:[], step:{id:'startup',attempt:1},
  reply:() => ({text:sequence.defaultReply})};
const {openProfile} = await import('./profile.mjs');
const {qqDriver} = await import('./qq.mjs');
const profile = await openProfile({...config,root,dir,repo,state});
const answers = [], errors = [];
const {scenario} = await import('./scenario.mjs');
const sequenceRun = scenario(profile,state,sequence,setTime);
let qq;
try {
  qq = await qqDriver(profile,state,config.ports.oneBot);
  for (const step of sequence.steps) {
    state.step = {id:step.id,attempt:1};
    const start = profile.agent.session.snapshotEvents().length;
    const firstStream = profile.streams.length, firstRow = profile.ledger().length;
    sequenceRun.prepare(step);
    try {
      if (step.action) await sequenceRun.action(step);
      else answers.push(await qq.send(step));
      await sequenceRun.drain();
      await sequenceRun.after(step,start);
    } finally {
      const rows = profile.ledger().slice(firstRow), streams = profile.streams.slice(firstStream);
      if (rows.length !== streams.length) errors.push('step ledger/streams: '+step.id);
      for (const [i,stream] of streams.entries()) {
        if (stream.step === step.id && rows[i]?.session_id === stream.session && rows[i].purpose === stream.purpose)
          stream.ledgerRow = rows[i].rowid;
      }
    }
    if (sequenceRun.evidence.projections) throw Error('unexpected-slim-projection');
  }
  errors.push(...sequenceRun.validate(config.off));
} catch (error) { errors.push(String(error.message ?? 'step-failed')); }
finally {
  await qq?.close();
  await profile.ctx.fiber.dispose();
  writeFileSync(join(dir,'result.json'),JSON.stringify({answers,errors,streams:profile.streams,
    ledger:profile.ledger(),switches:profile.switches,blocked:state.blocked,evidence:sequenceRun.evidence}));
}
