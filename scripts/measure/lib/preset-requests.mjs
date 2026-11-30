import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdirSync, readFileSync} from 'node:fs';
import {companionPresets} from '../../../dist/src/core/companion-presets.js';

export async function capturePresetRequests(profile,state,{reference}) {
  const {ctx,workspace,agent:home,root,dir}=profile;
  const external=join(dir,'outside');
  mkdirSync(external);
  const other=await ctx.workspaceRegistry.create(external,'SYNTHETIC_其他工作区');
  async function create(workspaceId,sessionId,agentPreset){
    await ctx.sessionController.create({workspaceId,sessionId,agentPreset});
    const {agent,error}=await ctx.sessionController.resolveAgent(sessionId);
    assert.ok(agent,error?.message);
    return agent;
  }
  async function say(agent,step) {
    state.step={id:step,attempt:1};
    agent.followup({role:'user',id:'SYNTHETIC_input_'+step,source:{kind:'user'},content:[{type:'text',text:'SYNTHETIC_固定输入'}]});
    await agent.whenIdle();
    await ctx.sessions.flush(agent.session);
    const end=agent.session.snapshotEvents().filter(e=>e.type==='turn/end').at(-1);
    assert.equal(end?.data.reason.kind,'completed',JSON.stringify(end?.data.reason));
  }
  async function compact(agent, label) {
    const originalReply = state.reply;
    const summary = 'SYNTHETIC_我和主人约好明天抄潮汐表。';
    state.reply = ({purpose}) => ({text: purpose === 'compaction' ? summary : 'SYNTHETIC_收到'});
    try {
      state.step = {id: label+'-compact', attempt: 1};
      const engine = ctx.agentPresets.serviceFor(agent, 'compaction');
      const result = await engine.compactNow(agent, AbortSignal.timeout(60000));
      assert.ok(result?.shadowedSeqs.length, '原生压缩没有替换历史');
      assert.ok(await ctx.sessions.flush(agent.session));
      const recorded = agent.session.eventAt(result.summarySeq);
      assert.equal(recorded?.type, 'compaction/summary');
      assert.equal(recorded.data.compactionId, result.compactionId);
      assert.equal(recorded.data.summary[0].text, summary);
    } finally {state.reply = originalReply;}
  }
  // 复用首轮合成回复作为可压缩区间，普通请求仍用同一条固定输入。
  const history='SYNTHETIC_灯塔的合成潮汐笔记。'.repeat(96);
  const originalReply=state.reply;
  const outside = await create(other.id,'outside-standard','standard');
  state.reply=()=>({text:history});
  try {await say(outside,'outside');} finally {state.reply=originalReply;}
  await compact(outside, 'outside');
  await say(outside,'outside-continue');
  if(reference)return;
  const {face}=companionPresets, registry=ctx.agentPresets;
  // Dispose the owned handle, then let the native controller read the actual log.
  const handle=await ctx.agents.create({sessionId:'blank-switch',meta:{cwd:root,agentPreset:'standard'},
    setup:async agentCtx=>{await registry.mount(agentCtx,'standard');}});
  await workspace.attachSession(handle.agent.id);
  for(const preset of [...Object.values(companionPresets).flatMap(row=>[row.id,'standard']),face.id]){
    await registry.select(handle.agent,preset);
    assert.equal(handle.agent.session.header.agentPreset,'standard');
    assert.equal(profile.host.workspace.sessionStatus(handle.agent.session,ctx.workspaceRegistry)?.state,
      preset===face.id ? 'ready' : undefined);
  }
  await ctx.sessions.flush(handle.agent.session);
  await handle.dispose();
  assert.equal(ctx.agents.get('blank-switch'),undefined);
  const resumed=await ctx.sessionController.resolveAgent('blank-switch');
  assert.ok(resumed.agent,resumed.error?.message);
  assert.equal(registry.presetForSession(resumed.agent.session),face.id);
  assert.equal(profile.host.workspace.sessionStatus(resumed.agent.session,ctx.workspaceRegistry)?.state,'ready');
  const inside=await create(workspace.id,'inside-standard','standard');
  await say(inside,'inside');
  for (const [workspaceId,preset] of [[other.id,face.id],[workspace.id,companionPresets.life.id]]) {
    const invalid=await create(workspaceId,'misplaced-'+preset,preset);
    const count=profile.streams.length;
    // 工作区外的「当面」报原文；工作区内手动新开的「生活」报专用提示（rc.3）。
    await assert.rejects(say(invalid,'misplaced'),preset===face.id ? /这是伙伴预设，请在伙伴工作区使用，或切回标准预设/ : /「生活」只有一个/);
    assert.equal(profile.streams.length,count);
  }
  const child=await ctx.agents.create({sessionId:'inherited-face',agentOptions:{provider:'deepseek-official',model:'deepseek-flash'},meta:{cwd:root,agentPreset:face.id,origin:'subagent'},
    setup:async agentCtx=>{await registry.mount(agentCtx,face.id);}});
  try {
    await workspace.attachSession(child.agent.id);
    const count=profile.streams.length;
    await assert.rejects(say(child.agent,'inherited'),/这是伙伴预设，请在伙伴工作区使用，或切回标准预设/);
    assert.equal(profile.streams.length,count);
  } finally {await child.dispose();}
  for (const {id} of Object.values(companionPresets)) {
    const agent = id===companionPresets.life.id ? home : await create(workspace.id,'face',id);
    assert.equal(ctx.agentPresets.presetForSession(agent.session),id);
    assert.ok(ctx.agentPresets.serviceFor(agent,'compaction'));
    state.reply=({request})=>request===1 ? {id:'SYNTHETIC_write',name:'write',
      input:{file_path:join(root,'SYNTHETIC_'+id+'.txt'),content:'SYNTHETIC_写入回执'}} : {text:history};
    await say(agent,id);
    const events=agent.session.snapshotEvents();
    assert.ok(events.some(e=>e.type==='tool/result' && !e.data.message.isError && e.data.message.toolCallId==='SYNTHETIC_write'));
    assert.equal(readFileSync(join(root,'SYNTHETIC_'+id+'.txt'),'utf8'),'SYNTHETIC_写入回执');
    await compact(agent, id);
  }

  state.step={id:'enable-life',attempt:1};
  state.reply=()=>({text:'SYNTHETIC_合成回答'});
  await ctx.petLife.control(workspace.id,true);
  await home.whenIdle();
  for (const {id} of Object.values(companionPresets)) {
    const agent=id===face.id ? ctx.agents.get('face') : home;
    await say(agent,'running-'+id);
  }
  await ctx.petLife.control(workspace.id,false);

  const faceRow=profile.companionRows.find(row=>row.config.id===face.id);
  const cold=await ctx.agents.create({sessionId:'cold-uninstall',meta:{cwd:root,agentPreset:'standard'},
    setup:async agentCtx=>{await registry.mount(agentCtx,'standard');}});
  await workspace.attachSession(cold.agent.id);
  await registry.select(cold.agent,face.id);
  await ctx.sessions.flush(cold.agent.session);
  await cold.dispose();

  await ctx.loader.remove(faceRow.id);
  await ctx.loader.await();
  // A compatibility policy can disable a single child while the preset remains valid.
  const incomplete=structuredClone(faceRow);
  incomplete.config.plugins.find(row=>row.id==='time-context').disabled=true;
  await ctx.loader.create(incomplete);
  await ctx.loader.await();
  const broken=await create(workspace.id,'incomplete-face',face.id);
  assert.ok(!ctx.agentPresets.inspectCompositions(broken.ctx)[0].modules.some(row=>row.moduleName==='@deepseek-ai/dsh-time-context'));
  const count=profile.streams.length;
  state.reply=()=>({text:'SYNTHETIC_完成'});
  await assert.rejects(say(broken,'incomplete'),/伙伴预设.*time-context/);
  assert.equal(profile.streams.length,count,'预设缺子项仍然发出了模型请求');
  await profile.unload();
  assert.equal(ctx.get('petCore'),undefined);
  await say(inside,'unloaded-standard');
  const missing=await ctx.sessionController.resolveAgent('cold-uninstall');
  assert.ok(missing.error && !missing.agent, '预设已卸载的会话仍被冷恢复');
  const reader=await ctx.sessionPersistence.open('cold-uninstall','read');
  try {
    assert.ok((await reader.read()).events.some(e=>e.type==='agent-preset/selected' && e.data.agentPreset===face.id));
  } finally {await reader.close();}
  assert.equal(readFileSync(join(root,'SYNTHETIC_'+face.id+'.txt'),'utf8'),'SYNTHETIC_写入回执');
}
