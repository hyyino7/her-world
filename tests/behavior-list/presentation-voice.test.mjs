import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveCompanionHome} from '../../dist/tests/behavior-list/entries.js';
import {registerVoiceProvider} from '../../dist/src/voice/upstream/host/voice/registry.js';
import {eventually} from './entries-lifecycle.test.mjs';
import {presentationFixture,selectHome} from './presentation-r7-fixture.mjs';

const audio = {audio:'AA=='};
const signal = () => new AbortController().signal;
const hear = (room, id, caller = signal()) => room.request(id,'roomVoice',{operation:'hear',payload:audio},'hear',caller);

test('Voice 与 Room 分别撤销时，旧录音结束且重载后只接受新识别', {timeout:10_000}, async t => {
  const f=await presentationFixture(t);
  let recognition;
  await f.ctx.plugin(scope=>scope.provide('speechToText',{
    resolve:value=>value,listProviders:()=>['fixture'],
    transcribe(_audio,signal) { return recognition(signal); },
  }));
  await f.mount('room');
  await f.mount('voice');
  const voiceFor = () => f.core.native.voiceTable.lookup(f.ctx);
  for (const owner of ['voice','room']) {
    const entered=Promise.withResolvers(), late=Promise.withResolvers();
    t.after(()=>late.resolve({text:'released during cleanup'}));
    recognition=signal=>{entered.resolve(signal);return late.promise;};
    const oldRoom=f.ctx.petRoom, oldVoice=voiceFor(), caller=signal();
    assert.ok(oldVoice);
    const cancelled=assert.rejects(hear(oldRoom,f.id,caller),{name:'AbortError'});
    const providerSignal=await entered.promise;
    await f.unmount(owner);
    await cancelled;
    assert.equal(providerSignal.aborted,true);
    assert.equal(caller.aborted,false);
    if (owner==='room') {
      assert.ok(voiceFor());
      oldVoice.assertCurrent();
    } else {
      assert.equal(voiceFor(),undefined);
      await assert.rejects(oldVoice.handle({rest:'voice/voices',method:'GET'}),{name:'AbortError'});
    }

    await f.mount(owner);
    recognition=async()=>({text:'current recording'});
    late.resolve({text:'obsolete recording'});
    assert.deepEqual(await hear(f.ctx.petRoom,f.id),{ok:true,text:'current recording'});
  }
});

test('桌宠和 Room 复用语音登记，缺组件或只有合成时沿用原有回包', async t => {
  const f=await presentationFixture(t);
  await f.mount('desktop');
  await f.mount('platform');
  await f.mount('room');
  t.after(f.ctx.petDesktop.onPresentation(()=>{},()=>true));
  const desktop=f.ctx.petDesktop.features, room=f.ctx.petRoom, platform=f.ctx.petPlatform;
  const platformURL=new URL('http://fixture.invalid/chatpet-presentation/voice/voices');
  await assert.rejects(hear(room,f.id),/语音组件尚未启用/);
  await assert.rejects(desktop.request({path:'/voice/voices'}),/语音组件尚未启用/);
  assert.equal((await platform.handle(platformURL,'GET',undefined,signal())).status,503);
  assert.equal(f.core.native.voiceTable.lookup(f.ctx),undefined);

  await f.mount('voice');
  assert.deepEqual(f.core.native.voiceTable.lookup(f.ctx).availability(),{speak:true,hear:false});
  assert.equal((await hear(room,f.id)).reason,'unsupported');
  assert.ok((await desktop.request({path:'/voice/voices'})).voices.length>1);
  assert.equal((await platform.handle(platformURL,'POST',undefined,signal())).status,405);

  const speech=Buffer.from('synthetic speech');
  t.after(registerVoiceProvider({id:'synthetic',name:'synthetic',synthesize:async()=>speech}));
  const result=await desktop.request({path:'/voice/speak',method:'POST',body:JSON.stringify({text:'fixture reply'})});
  assert.deepEqual(result,{audio:speech.toString('base64'),mediaType:'audio/mpeg'});
});
