import test from 'node:test';
import assert from 'node:assert/strict';
import {companionPresets} from '../../src/core/companion-presets.js';
import {DEFAULT_COMPANION_SETTINGS} from '../../src/core/companion-settings.js';
import type {Context} from '@deepseek-ai/cordis';
import type {PetCoreHost} from '../../src/core/index.js';
import {createLifeSourceAdapter,registerLifeToolPolicy} from '../../src/living/plan/tool-policy.js';
import {apply} from '../../src/core/native/agent.js';
import {CoreNative} from '../../src/core/native/conversation.js';
import type {CoreRuntime} from '../../src/core/runtime.js';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {createSession} from '../support/session.js';
import {SessionId} from '@deepseek-ai/dsh-session';

function fixture() {
  const handlers=new Map<string,Function[]>(),guards:Function[]=[];
  let storageId='bank',allowed:string[]|undefined;
  const id=SessionId('home');
  const session=createSession(id,[],{isSeeded:false,createdAt:0,cwd:'/fixture',agentPreset:companionPresets.life.id});
  const agent:any={id,status:'idle',session,
    ctx:{tools:{restrict({allow}:any){allowed=allow;return()=>{allowed=undefined;};}}}};
  const native=Object.assign(new CoreNative({} as CoreRuntime),{
    tools:()=>[],observeInputs:()=>[],begin:async()=>{},finish(){},finishTurn:async()=>{},memoryFor:()=>undefined,guardTool(){},
    lastOwnerDialogue:()=>undefined,
  });
  const status={state:'ready',target:{id:'world',path:'/fixture'}};
  const records={awaitWriteReady:async()=>true};
  const host={native,records:{forWorkspace:()=>records,timeZone:'UTC'},workspace:{homeScope:()=>undefined,
    runtime:{config:{dataDir:'/fixture'},identity:()=>({displayName:'Fixture'})},currentPreset:()=>session.header.agentPreset,status:()=>status,storageId:()=>storageId,
    companionSettings:()=>DEFAULT_COMPANION_SETTINGS}} as unknown as PetCoreHost;
  const ctx={on(name:string,fn:Function){handlers.set(name,[...(handlers.get(name)??[]),fn]);return()=>{};},effect(factory:()=>void){factory();},get(){return undefined;},
    tools:{getAll:()=>['read','write','pet_diary_write','pet_self_write','bash','life_plan_read'].map(name=>({name})),register:()=>()=>{},include:()=>()=>{},guard(fn:Function){guards.push(fn);return()=>{};}},
    agents:new Map([[agent.id,agent]]),logger:()=>({debug(){},warn(){}})} as unknown as Context;
  registerLifeToolPolicy(ctx,native.toolTable);
  native.sourceTable.register(createLifeSourceAdapter(ctx,host,()=>true));
  const stop=apply(ctx,host,{sessionStatus:()=>status} as any);
  let turn=0;
  async function start(source:any) {
    agent.status='idle';const message=createUserMessage({source,content:[{type:'text',text:'fixture'}]});
    for(const fn of handlers.get('agent/inbox/inserted')??[])fn({agent,message});
    session.append('turn/start',{turn:++turn});
    const decision=await handlers.get('agent/pre-step')!.at(-1)!({agent,turn,step:1,messages:[message],signal:new AbortController().signal},async()=>({kind:'enter',messages:[]}));
    for(const input of [...decision.messages,message])session.append('user/message',input,{surfaceOp:'append'});
    agent.status='running';return allowed;
  }
  async function end(kind:'completed'|'aborted') {
    const reason=kind==='aborted'?{kind,reason:{kind:'user' as const}}:{kind};
    const event=session.append('turn/end',{turn,reason});
    await handlers.get('session/event')!.at(-1)!(session,event);agent.status='idle';
  }
  return {start,end,stop,denial:(name:string)=>guards.map(guard=>guard({agent,name})).find(Boolean),rebind(){storageId='other';}};
}
const review={kind:'dsh-world-life',purpose:'review',reviewDay:'2026-11-14'},alarm={kind:'dsh-world-life'};

test('interrupted review keeps record tools through the next Life alarm, then releases them',async t=>{
  const f=fixture();t.after(f.stop);
  assert.ok((await f.start(review))?.includes('pet_diary_write'));await f.end('aborted');
  const resumed=await f.start(alarm);assert.ok(resumed?.includes('read'));assert.ok(resumed?.includes('pet_diary_write'));
  assert.ok(!resumed?.includes('write'));assert.ok(!resumed?.includes('bash'));
  await f.end('completed');assert.ok(!(await f.start(alarm))?.includes('pet_diary_write'));await f.end('completed');
});

for(const change of ['binding','owner'] as const)test('interrupted review does not leak permission after '+change,async t=>{
  const f=fixture();t.after(f.stop);await f.start(review);await f.end('aborted');
  if(change==='binding')f.rebind();else {assert.equal(await f.start({kind:'user'}),undefined);await f.end('completed');}
  assert.ok(!(await f.start(alarm))?.includes('pet_diary_write'));await f.end('completed');
});

test('review tool refusal names the permitted recovery path without lifting the mask',async t=>{
  const f=fixture();t.after(f.stop);await f.start(review);
  assert.match(f.denial('bash'),/read.*pet_diary_write/);
  assert.match(f.denial('bash'),/pet_self_write/);
  await f.end('completed');await f.start({kind:'user'});assert.equal(f.denial('bash'),undefined);await f.end('completed');
});
