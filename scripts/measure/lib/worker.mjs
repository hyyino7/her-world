import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fixtureClock} from './clock.mjs';

assert.ok(process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1');
const repo = fileURLToPath(new URL('../../../',import.meta.url)), root = process.cwd(), dir = dirname(root);
const config = JSON.parse(readFileSync(join(dir,'input.json')));
const sequence = JSON.parse(readFileSync(new URL('../sequence.json',import.meta.url)));
const setTime = fixtureClock(dir,sequence.days[0]);
const state = {id:config.id, fake:config.fake, blocked:[], step:{id:'startup',attempt:1},
  reply:() => ({text:sequence.defaultReply})};
const {openProfile} = await import('./profile.mjs');
const {qqDriver} = await import('./qq.mjs');
const profile = await openProfile({...config,root,dir,repo,state});
const answers = [], errors = [];
let qq;
try {
  qq = await qqDriver(profile,state);
  for (const [i,step] of sequence.steps.entries()) {
    state.step = {id:step.id,attempt:1};
    setTime(Date.parse(sequence.days[0]) + i * sequence.intervalMs);
    answers.push(await qq.send(step));
  }
} catch (error) { errors.push(String(error.message ?? 'step-failed')); }
finally {
  await qq?.close();
  await profile.ctx.fiber.dispose();
  writeFileSync(join(dir,'result.json'),JSON.stringify({answers,errors,streams:profile.streams,
    ledger:profile.ledger(),switches:profile.switches,blocked:state.blocked,evidence:{model:profile.model}}));
}
