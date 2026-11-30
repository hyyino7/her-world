import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {probePort} from './confinement.mjs';
import {fixtureClock} from './clock.mjs';

assert.ok(process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1');
const repo = fileURLToPath(new URL('../../../',import.meta.url)), root = process.cwd(), dir = dirname(root);
const config = JSON.parse(readFileSync(join(dir,'input.json')));
assert.equal(config.presetChecks,true);
if (config.probe) {
  const probe = await probePort(config.probe);
  // Write the failed qualification too, before loading any model adapter.
  writeFileSync(join(dir,'probe.json'),JSON.stringify(probe));
  assert.ok(probe.denied,'无关回环端口没有被系统拒绝 '+probe.code);
}
const sequence = JSON.parse(readFileSync(new URL('../sequence.json',import.meta.url)));
fixtureClock(dir,sequence.days[0]);
const state = {id:config.id, blocked:[], step:{id:'startup',attempt:1},
  reply:() => ({text:sequence.defaultReply})};
const {openProfile} = await import('./profile.mjs');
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
} else {
  const {capturePresetRequests}=await import('./preset-requests.mjs');
  try { await capturePresetRequests(profile,state,config); }
  finally {
    await profile.ctx.fiber.dispose();
    writeFileSync(join(dir,'result.json'),JSON.stringify({blocked:state.blocked,streams:profile.streams}));
  }
}
