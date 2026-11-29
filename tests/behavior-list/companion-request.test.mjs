import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './fixture.mjs';

test('C2 当面首步模型请求使用中文身份和伙伴工具',async t=>{
  const f=await fixture(t,{policy:true,life:false,economy:false,emotion:true});
  const {sessionId}=await f.service('sessionController').create({workspaceId:'world',sessionId:'face-request',agentPreset:'chatpet-companion-face'});
  const turn=await f.begin(sessionId);
  assert.match(turn.prompt.system??turn.prompt.text??JSON.stringify(turn.prompt.sections),/你是Fixture，主人的伙伴。请用中文、以第一人称思考和写记忆：「我」就是你自己；提到主人时明确指主人，不用「他」「她」代称。/);
  assert.ok(f.schemas(turn).includes('pet_emotion_update'));
  assert.ok(!f.schemas(turn).includes('bash'));
  await f.end(turn);
});
