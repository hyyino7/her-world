import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {createRequire, registerHooks} from 'node:module';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {mountFixtureServices} from '../../scripts/lib/native-fixture-mount.mjs';
import {call, say} from '../../scripts/checks/lib/native-conversation-scenarios.mjs';
import {app} from '../../scripts/measure/lib/profile.mjs';

const file = fileURLToPath(import.meta.url);
const repo = dirname(dirname(dirname(file)));
const headings = ['正在聊的事','谁说了什么','我做了什么、答应了什么','我的感受','接下来','要记住的细节'];
const summary = '我记得主人提过合成画册。';

if (process.argv[2] === '--c3-worker') {
  assert.equal(process.env.ELECTRON_RUN_AS_NODE,'1');
  await exercise();
} else if (process.argv[2] === '--rc5') {
  runInstalled();
} else {
  test('C3 中文摘要按会话模型策略发出，完整输出才能生成本次事务凭证', testSummary);
  test('C3 rc.5 两份预设隔离执行五条压缩路径并完整提交事务', {
    skip: !existsSync(join(app,'MacOS/DeepSeek Harness')) && '需要本机 rc.5 宿主',
  }, runInstalled);
}

function runInstalled() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'her-world-c3-')));
  try {
    const pkg = join(dir,'profile/node_modules/her-world');
    mkdirSync(pkg,{recursive:true});
    const env = {PATH:dirname(process.execPath)+':/usr/bin:/bin',HOME:dir,TMPDIR:dir,
      XDG_CONFIG_HOME:dir,npm_config_offline:'true',npm_config_ignore_scripts:'true',CI:'true'};
    const pnpm = process.env.npm_execpath || execFileSync('mise',['which','pnpm'],{cwd:repo,encoding:'utf8'}).trim();
    const tgz = join(dir,'candidate.tgz');
    execFileSync(pnpm,['pack','--out',tgz],{cwd:repo,env});
    execFileSync('/usr/bin/tar',['xzf',tgz,'--strip-components','1','-C',pkg],{env});
    execFileSync(join(app,'MacOS/DeepSeek Harness'),['--expose-internals',file,'--c3-worker'],{
      cwd:dir,stdio:'inherit',timeout:120000,env:{...env,ELECTRON_RUN_AS_NODE:'1',
        DSH_HOME:join(dir,'dsh'),DSH_AGENTS_HOME:join(dir,'agents'),DSH_TELEMETRY_DISABLED:'1'},
    });
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

async function exercise() {
  const dir = realpathSync(process.cwd());
  const anchor = join(app,'Resources/app.asar/dsh/package.json');
  const hostRequire = createRequire(anchor);
  assert.equal(hostRequire('./package.json').version,'0.2.2-rc.5');
  const load = name => import(hostRequire.resolve('@deepseek-ai/'+name));
  const paths = await load('dsh-home-paths');
  assert.equal(process.env.HOME,dir);
  assert.equal(paths.resolveDshHome(),join(dir,'dsh'));
  assert.equal(paths.resolveAgentsHome(),join(dir,'agents'));
  const pkg = join(dir,'profile/node_modules/her-world');
  const installed = createRequire(join(pkg,'package.json'));
  const bundle = installed('./package.json');
  const peers = new Map(Object.keys(bundle.peerDependencies).map(name=>[name,hostRequire.resolve(name)]));
  const corePath = installed.resolve('her-world/00-Core');
  peers.set('her-world/00-Core',corePath);
  registerHooks({resolve(name,context,next) {
    return peers.has(name) ? {url:pathToFileURL(peers.get(name)).href,shortCircuit:true} : next(name,context);
  }});
  const fromPackage = relative => import(pathToFileURL(join(pkg,relative)));
  const {parse} = await import('yaml');
  const rows = parse(readFileSync(join(pkg,bundle.dsh.bundle.patch),'utf8')).flatMap(p=>p.insert ?? []);
  const presets = rows.filter(row=>row.config?.id?.startsWith('chatpet-companion-'));
  assert.equal(presets.length,2);
  const {Context} = await load('cordis');
  const {LlmAdapter,LlmError,CONTEXT_WINDOW_EXCEEDED_CODE,createUserMessage} = await load('dsh-llm');
  const ctx = new Context();
  ctx.baseUrl = pathToFileURL(anchor).href;
  const root = join(dir,'workspace');
  mkdirSync(root);
  const longFile = join(root,'sample.txt');
  writeFileSync(longFile,Array.from({length:260},(_,i)=>i+' '+'SYNTHETIC data '.repeat(5)).join('\n'));
  const provider = 'local-fixture', calls = [];
  const state = {tool:false,overflow:false,failSummary:false};
  class Fixture extends LlmAdapter {
    async resolveModel(provider,id) {
      return {provider,id,name:id,systemPromptUpdate:'in-history',context:{contextWindow:id==='wide'?1_000_000:110_000}};
    }
    async *stream(options) {
      const {purpose,model,sessionId}=options;
      calls.push({purpose,model,sessionId});
      if (purpose === 'compaction') {
        if (state.failSummary) {
          for await (const chunk of say(summary)) {
            yield chunk.type==='finish' ? {type:'finish',reason:{kind:'max-tokens'}} : chunk;
          }
          return;
        }
        yield* say(summary);
      } else if (state.overflow) {
        state.overflow=false;
        throw new LlmError('SYNTHETIC overflow',CONTEXT_WINDOW_EXCEEDED_CODE);
      } else if (state.tool) {
        state.tool=false;
        yield* call('read',{file_path:longFile});
      } else yield* say('SYNTHETIC 完成。');
    }
  }
  try {
    await mountFixtureServices(ctx,load,root);
    ctx.llm.registerAdapter([provider],new Fixture());
    assert.deepEqual(ctx.llm.listProviders().map(row=>row.id),[provider]);
    // A real, deliberately inactive root engine makes service replacement observable.
    const {BasicCompactionEngine} = await load('dsh-compaction-basic');
    const globalEngine = await ctx.plugin(BasicCompactionEngine,{auto:false});
    const original = value => value?.[Symbol.for('cordis.original')] ?? value;
    const rootEngine = original(ctx.get('compaction'));
    assert.ok(rootEngine instanceof BasicCompactionEngine);
    await ctx.plugin(await import(pathToFileURL(corePath)),{cwd:root,dataDir:join(root,'.chatpet/data/core'),
      scopeId:'fixture',companionId:'fish',ownerActorId:'owner',displayName:'C3',character:'合成伙伴'});
    const host=ctx.petCore, workspace=await ctx.workspaceRegistry.create(root,'C3');
    const req=id=>host.operator.request(id);
    function ok(result) { assert.ok(result.ok,result.error?.code); return result.value; }
    const prefs=ok(await host.services.preferences.read(req('read'),{}));
    const saved=ok(await host.services.preferences.save(req('bind'),{expectedRevision:prefs.revision,
      conversation:prefs.conversation,workspace:{id:workspace.id,path:root,title:'C3'}}));
    ok(await host.services.workspace.initialize(req('init'),{expectedPreferencesRevision:saved.revision}));
    const {CompanionCompactionEngine} = await fromPackage('dist/src/core/companion-compaction.js');
    async function mount(row) {
      await ctx.loader.create(row);
      await ctx.loader.await();
      return ctx.agentPresets.resolve(row.config.id);
    }
    for (const row of presets) {
      const preset=await mount(row);
      assert.ok(!preset.broken,preset.broken);
    }
    const registry=ctx.agentPresets;
    const requestInputs = [];
    const stream = ctx.llm.stream.bind(ctx.llm);
    ctx.llm.stream = options => {
      if (options.purpose==='compaction') {
        const session=ctx.agents.get(options.sessionId).session, events=session.snapshotEvents();
        const start=events.findLast(e=>e.type==='compaction/start');
        const nodes=session.surface.nodes, first=session.eventAt(nodes[0]);
        requestInputs.push({options,start,system:first.type==='system/message'?session.deriveEventMessage(first):undefined,
          tools:session.requestHeader().tools,toolHistory:session.toolHistory()});
      }
      return stream(options);
    };
    const engines=[];
    async function open(preset,sessionId) {
      const handle=await ctx.agents.create({sessionId,agentOptions:{provider,model:'wide',maxTokens:512},
        meta:{cwd:root,agentPreset:preset},setup:scope=>registry.mount(scope,preset).then(()=>{})});
      await workspace.attachSession(handle.agent.id);
      return handle;
    }
    async function send(agent,text) {
      const begin=agent.session.seq;
      agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text}]}));
      await agent.whenIdle();
      const events=agent.session.snapshotEvents().slice(begin);
      const reason=events.findLast(e=>e.type==='turn/end')?.data.reason;
      assert.equal(reason?.kind,'completed',JSON.stringify(reason));
      return events;
    }
    const corpus = 'SYNTHETIC context from the conversation. ';
    function checkTransactions(agent,events,expectSuccess=true) {
      const starts=events.filter(e=>e.type==='compaction/start');
      assert.ok(starts.length>0,'请求没有触发压缩');
      for(const start of starts) {
        const id=start.data.compactionId;
        const end=events.filter(e=>e.type==='compaction/end' && e.data.compactionId===id);
        const rows=events.filter(e=>e.type==='compaction/summary' && e.data.compactionId===id);
        const replacements=events.filter(e=>e.type==='user/message' && e.data.source.compactionId===id && e.surfaceOp?.op==='replace');
        assert.equal(end.length,1);
        assert.equal(rows.length,expectSuccess?1:0);
        assert.equal(replacements.length,rows.length);
        const input=requestInputs.find(row=>row.start===start || row.start.data.compactionId===id);
        assert.ok(input);
        const {messages,tools,toolHistory}=input.options;
        const instruction=messages.at(-1);
        assert.equal(instruction.role,'user');
        assert.equal(instruction.content.length,1);
        const text=instruction.content[0].text;
        assert.deepEqual([...text.matchAll(/^## (.+)$/gm)].map(m=>m[1]),headings);
        assert.doesNotMatch(text,/compaction engine|AI coding assistant|English engineering prose/);
        assert.match(text,/用中文、第一人称写/);
        assert.deepEqual(tools,input.tools);
        assert.deepEqual(toolHistory,input.toolHistory);
        if(!expectSuccess) {assert.ok(end[0].data.error);continue;}
        assert.equal(end[0].data.error,undefined);
        const expected=rows[0].data.shadowedSeqs.map(seq=>agent.session.deriveEventMessage(agent.session.eventAt(seq))).filter(Boolean);
        if(input.system) expected.unshift(input.system);
        assert.deepEqual(messages.slice(0,-1),expected);
        const invoked=expected.filter(m=>m.role==='assistant').flatMap(m=>m.content.filter(b=>b.type==='tool-call').map(b=>b.id));
        const returned=expected.filter(m=>m.role==='tool').map(m=>m.toolCallId);
        assert.deepEqual(invoked.toSorted(),returned.toSorted());
        assert.ok(replacements[0].sourceEventSeqs.includes(rows[0].seq));
        assert.ok(replacements[0].data.content.some(b=>b.text===summary));
        assert.equal(rows[0].data.llmStreamCall,true);
      }
      return starts;
    }
    for(const row of presets) {
      const id=row.config.id;
      const handle=await open(id,id.split('-').at(-1)), agent=handle.agent;
      if(id.endsWith('-life')) host.workspace.writeCompanionHome(host.workspace.homeScope(),undefined,{sessionId:agent.id});
      assert.deepEqual(registry.inspectCompositions(agent.ctx).map(r=>r.leakedServices),[[]]);
      const engine=registry.serviceFor(agent,'compaction');
      assert.ok(engine instanceof CompanionCompactionEngine);
      engines.push(original(engine));
      assert.equal(original(ctx.get('compaction')),rootEngine);

      state.tool=true;
      const first=await send(agent,corpus.repeat(100));
      assert.ok(first.some(e=>e.type==='tool/result' && !e.data.message.isError));
      let start=agent.session.seq;
      const command=await ctx.commands.execute(agent,'/compact',[],new AbortController().signal);
      assert.equal(command?.result.kind,'success',command?.result.text);
      const manual=agent.session.snapshotEvents().slice(start);
      const [txn]=checkTransactions(agent,manual);
      assert.equal(txn.data.sourceCommandId,command.commandId);
      assert.ok(manual.find(e=>e.type==='compaction/summary').data.shadowedSeqs.some(seq=>agent.session.eventAt(seq).type==='tool/result'));

      await send(agent,corpus.repeat(100));
      start=agent.session.seq;
      const idle=await engine.compactNow(agent,new AbortController().signal);
      const [standalone]=checkTransactions(agent,agent.session.snapshotEvents().slice(start));
      assert.equal(standalone.data.turn,null);
      const reader=await ctx.sessionPersistence.open(agent.id,'read');
      try {
        assert.equal((await reader.read()).events.find(e=>e.seq===idle.endSeq)?.data.compactionId,idle.compactionId);
      } finally {await reader.close();}

      await send(agent,corpus.repeat(100));
      start=agent.session.seq;
      state.failSummary=true;
      try {await assert.rejects(engine.compactNow(agent,new AbortController().signal));}
      finally {state.failSummary=false;}
      checkTransactions(agent,agent.session.snapshotEvents().slice(start),false);
      state.overflow=true;
      const beforeOverflow=calls.length;
      checkTransactions(agent,await send(agent,'溢出后重试'));
      assert.deepEqual(calls.slice(beforeOverflow).map(row=>row.purpose??'conversation'),['conversation','compaction','conversation']);

      for(let i=0;i<5;i++) await send(agent,corpus.repeat(1800));
      agent.model.select({provider,model:'narrow'});
      const switched=await send(agent,'换到小窗口');
      checkTransactions(agent,switched);
      assert.equal(switched.find(e=>e.type==='compaction/summary').data.model,'wide');
      assert.equal(agent.session.requestHeader().config.model,'narrow');

      // Keep enough short turns at the tail for the policy to select the older span.
      state.tool=true;
      const pressureStart=agent.session.seq;
      await send(agent,corpus.repeat(3000));
      for(let i=0;i<4;i++) await send(agent,corpus.repeat(3000));
      const pressure=agent.session.snapshotEvents().slice(pressureStart);
      const pruned=pressure.find(e=>e.type==='compaction/prune');
      assert.ok(pruned,'组内裁剪器未处理超阈值工具结果');
      const [oldSeq]=pruned.data.shadowedSeqs;
      const replacement=pressure.find(e=>e.type==='tool/result' && e.surfaceOp?.op==='replace' && e.sourceEventSeqs.includes(oldSeq));
      const size=message=>message.content.map(b=>b.text??'').join('').length;
      assert.ok(size(agent.session.eventAt(oldSeq).data.message)>8192);
      assert.ok(size(replacement.data.message)<8192);
      if(pressure.some(e=>e.type==='compaction/start')) checkTransactions(agent,pressure);
      await handle.dispose();
    }
    assert.notEqual(engines[0],engines[1]);
    for(const row of presets) await ctx.loader.remove(row.id);
    await ctx.loader.await();
    const face=presets.find(row=>row.config.id.endsWith('-face'));
    for(const variant of ['identity','engine','basic']) {
      const broken=structuredClone(face);
      const persona=broken.config.plugins.find(p=>p.id==='companion');
      const engine=broken.config.plugins.find(p=>p.id==='compaction').config[0];
      if(variant==='identity') persona.disabled=true;
      else if(variant==='engine') engine.disabled=true;
      else {engine.name='@deepseek-ai/dsh-compaction-basic';delete engine.config;}
      const count=calls.length, resolved=await mount(broken);
      if(variant==='engine') {
        assert.match(resolved.broken,/compaction/);
        await assert.rejects(open(face.config.id,'missing-engine'),/compaction/);
      } else {
        assert.ok(!resolved.broken,resolved.broken);
        const handle=await open(face.config.id,'wrong-'+variant);
        await assert.rejects(send(handle.agent,'首步'),variant==='identity'?/身份/:/压缩|引擎/);
        await handle.dispose();
      }
      assert.equal(calls.length,count);
      await ctx.loader.remove(broken.id);
      await ctx.loader.await();
    }
    assert.equal(original(ctx.get('compaction')),rootEngine);
    await globalEngine.dispose();
  } finally {await ctx.fiber.dispose();}
}

// The portable gate exercises the release SDK and durable store without a desktop host.
async function testSummary(t) {
  const {Context} = await import('@deepseek-ai/cordis');
  const {IMAGE_OFFLOAD_REQUIRED_CODE, LlmError} = await import('@deepseek-ai/dsh-llm');
  const {CompanionCompactionEngine, readCompanionTemplate} = await import('../../dist/src/core/companion-compaction.js');
  const {CoreStore} = await import('../../dist/src/core/storage.js');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'her-world-c3-summary-')));
  const store = new CoreStore(dir), ctx = new Context();
  const selection = {provider:'sample',model:'chat'}, sessionId = 'synthetic-face';
  const binding = {path:dir,workspaceId:'fixture',generation:1};
  const usage = {inputTokens:100,outputTokens:10};
  const requests = [], events = [];
  let finish = {kind:'stop'}, blocks = [{type:'text',text:summary}];
  const agent = {session:{id:sessionId,requestHeader:()=>({config:selection}),snapshotEvents:()=>events,
    toolHistory:()=>[]},options:{provider:'unused',model:'other'}};
  const input = {messages:[{role:'user',content:[{type:'text',text:'主人说要看合成画册。'}]}],tools:[]};
  t.after(async()=>{await ctx.fiber.dispose();store.close();rmSync(dir,{recursive:true,force:true});});
  await ctx.plugin(scope=>{
    scope.provide('sessions',{});
    scope.provide('tokenMeter',{});
    scope.provide('petCore',{workspace:{runtime:{store},homeScope:()=>binding}});
    scope.provide('petWorld',{sessionStatus:()=>({state:'ready'})});
    scope.provide('llm',{async *stream(options) {
      requests.push(options);
      yield {type:'usage',usage};
      for(const [index,block] of blocks.entries()) {
        yield {type:'block-start',index,blockType:block.type};
        yield {type:'block-end',index,block};
      }
      yield {type:'finish',reason:finish};
    }});
  });
  await ctx.plugin(CompanionCompactionEngine,{auto:false,modelPolicies:[{...selection,
    summarizationProvider:'other-provider',summarizationModel:'summary-route',maxTokens:512}]});
  const engine = ctx.get('compaction'), signal = new AbortController().signal;
  events.push({type:'compaction/start',data:{compactionId:'a'}});
  const result = await engine.summarize(input,agent,signal);
  assert.equal(requests.length,1);
  const [options] = requests;
  assert.deepEqual([options.provider,options.model,options.maxTokens,options.purpose,options.sessionId],
    ['other-provider','summary-route',512,'compaction',sessionId]);
  assert.equal(options.signal,signal);
  assert.deepEqual(options.messages.slice(0,-1),input.messages);
  assert.deepEqual(options.tools,input.tools);
  assert.deepEqual([...options.messages.at(-1).content[0].text.matchAll(/^## (.+)$/gm)].map(m=>m[1]),headings);
  assert.deepEqual(result.summary,[{type:'text',text:summary}]);
  assert.deepEqual(result.rawOutput,result.summary);
  assert.equal(result.llmStreamCall,true);
  assert.deepEqual(result.usage,usage);
  assert.equal(readCompanionTemplate(store,sessionId,'a',summary),'companion-1');
  assert.equal(readCompanionTemplate(store,sessionId,'a',summary+'。'),undefined);
  events.push({type:'compaction/end',data:{compactionId:'a'}},{type:'compaction/start',data:{compactionId:'b'}});
  finish={kind:'max-tokens'};
  await assert.rejects(engine.summarize(input,agent,signal),/truncated/);
  for (const reason of [
    {kind:'error', failure:{code:IMAGE_OFFLOAD_REQUIRED_CODE, message:'需卸载一张图片',
      status:413, providerRetryAfterMs:500, requestId:'fixture-offload', offloadImages:1}},
    {kind:'aborted', failure:{code:'ABORTED', message:'合成摘要请求已取消'}},
  ]) {
    finish = reason;
    await assert.rejects(engine.summarize(input,agent,signal),error=>{
      assert.ok(error instanceof LlmError);
      assert.equal(error.code, reason.failure.code);
      assert.equal(error.cause, reason.failure);
      assert.deepEqual(error.failure, reason.failure);
      return true;
    });
  }
  finish={kind:'stop'};
  for(const rejected of [[{type:'text',text:' '}],[{type:'reasoning',text:'只有思考'}]]) {
    blocks=rejected;
    await assert.rejects(engine.summarize(input,agent,signal),/no text/);
  }
  blocks=[{type:'text',text:summary},{type:'image',attachment:{attachmentId:'synthetic-image',
    mediaType:'image/png',bytes:8,width:1,height:1}}];
  await assert.rejects(engine.summarize(input,agent,signal),{code:'UNSUPPORTED_CONTENT'});
  assert.equal(readCompanionTemplate(store,sessionId,'b',summary),undefined);
  assert.equal(store.all('companion-compaction-template').length,1);
}
