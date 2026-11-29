import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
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
if (config.perspective) sequence.steps.find(s=>s.id==='arrival').reply = config.perspective.assistant;
const setTime = fixtureClock(dir,sequence.days[0]);
const state = {id:config.id, blocked:[], step:{id:'startup',attempt:1},
  reply:() => ({text:sequence.defaultReply})};
const {app,openProfile} = await import('./profile.mjs');
const {qqDriver} = await import('./qq.mjs');
const profile = await openProfile({...config,root,dir,repo,state});
if (config.resumeChecks) {
  try {
    const {face}= (await import('../../../dist/src/core/companion-presets.js')).companionPresets;
    const {agent,error}=await profile.ctx.sessionController.resolveAgent('blank-switch');
    assert.ok(agent,error?.message);
    assert.equal(agent.session.header.agentPreset,'standard');
    assert.equal(profile.ctx.agentPresets.composedPreset(agent.ctx),face.id);
    assert.equal(profile.host.workspace.sessionStatus(agent.session,profile.ctx.workspaceRegistry)?.state,'ready');
    assert.equal(profile.streams.length,0);
  } finally {await profile.ctx.fiber.dispose();}
} else if (config.presetChecks) {
  const {capturePresetRequests}=await import('./preset-requests.mjs');
  try { await capturePresetRequests(profile,state,config); }
  finally {
    await profile.ctx.fiber.dispose();
    writeFileSync(join(dir,'result.json'),JSON.stringify({blocked:state.blocked,streams:profile.streams}));
  }
} else await runSequence();

async function runSequence() {
  const answers = [], errors = [];
  const {scenario} = await import('./scenario.mjs');
  const sequenceRun = scenario(profile,state,sequence,setTime,config.perspective);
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
    if (config.perspective) {
      const hash = data => createHash('sha256').update(data).digest('hex');
      const session = profile.agent.session, events = session.snapshotEvents();
      const manual = sequenceRun.evidence.compressions.find(row=>row.step==='compact');
      const summary = manual && session.eventAt(manual.seq);
      const replacement = summary && events.find(e=>e.type==='user/message' && e.data.source.kind==='compact-checkpoint'
        && e.surfaceOp?.op==='replace' && e.sourceEventSeqs.includes(summary.seq));
      const preset = join(app,'Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml');
      sequenceRun.evidence.perspective = {host:sequence.host, home:session.id, agentPreset:session.header.agentPreset,
        standardSha256:hash(readFileSync(preset)), markers:config.perspective,
        manualSummary:manual?.seq, replacement:replacement?.seq,
        originalsRetained:!!replacement && summary.data.shadowedSeqs.length>0 && summary.data.shadowedSeqs.every(seq=>
          session.eventAt(seq)?.seq===seq && replacement.sourceEventSeqs.includes(seq)),
        recallHashes:[...new Set(events.filter(e=>e.type==='user/message' && e.data.source.kind==='chatpet-recall')
          .flatMap(e=>e.data.content.filter(b=>b.type==='text').map(b=>hash(b.text))))]};
    }
    await profile.ctx.fiber.dispose();
    writeFileSync(join(dir,'result.json'),JSON.stringify({answers,errors,streams:profile.streams,
      ledger:profile.ledger(),switches:profile.switches,blocked:state.blocked,evidence:sequenceRun.evidence}));
  }
}
