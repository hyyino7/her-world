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
import {scriptedSSE} from '../../scripts/measure/capture-server.mjs';
import {until} from '../../scripts/measure/lib/qq.mjs';

const file = fileURLToPath(import.meta.url);
const repo = dirname(dirname(dirname(file)));
const headings = ['正在聊的事','谁说了什么','我做了什么、答应了什么','我的感受','接下来','要记住的细节'];
const summary = '我记得主人提过合成画册。';
const c12Name = 'C12 闲置材料保留四轮、过滤工具内容并在撤回后冷读续聊';
const installedRequired = !existsSync(join(app,'MacOS/DeepSeek Harness')) && '需要本机 rc.5 宿主';

if (process.argv[2] === '--c3-worker') {
  assert.equal(process.env.ELECTRON_RUN_AS_NODE,'1');
  await exercise();
} else if (process.argv[2] === '--c12-worker') {
  assert.equal(process.env.ELECTRON_RUN_AS_NODE,'1');
  await exercise({memoryEnabled:true});
} else if (process.argv[2] === '--rc5') {
  runInstalled();
} else if (process.argv[2] === '--rc5-c12') {
  runInstalled('--c12-worker');
} else {
  test('C3 中文摘要按会话模型策略发出，完整输出才能生成本次事务凭证', testSummary);
  test('C12 两份同文检查点逐项撤回并保留主人独立重提', testCheckpointSources);
  test('C3 rc.5 两份预设隔离执行五条压缩路径并完整提交事务', {
    skip: installedRequired,
  }, () => runInstalled());
  test(c12Name,{skip:installedRequired},() => runInstalled('--c12-worker'));
}

function runInstalled(worker = '--c3-worker') {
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
    execFileSync(join(app,'MacOS/DeepSeek Harness'),['--expose-internals',file,worker],{
      cwd:dir,stdio:'inherit',timeout:120000,env:{...env,ELECTRON_RUN_AS_NODE:'1',
        DSH_HOME:join(dir,'dsh'),DSH_AGENTS_HOME:join(dir,'agents'),DSH_TELEMETRY_DISABLED:'1',
        CHATPET_C12_MODEL_KEY:'SYNTHETIC_C12'},
    });
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

async function exercise({memoryEnabled = false} = {}) {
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
  const provider = memoryEnabled ? 'deepseek-official' : 'local-fixture';
  const agentOptions = {provider,model:memoryEnabled ? 'deepseek-flash' : 'wide',maxTokens:512};
  const calls = [];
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
  const originalFetch = globalThis.fetch;
  try {
    const mountHost = await mountFixtureServices(ctx,load,root);
    const wire = memoryEnabled ? captureModelPosts(originalFetch) : undefined;
    if (wire) {
      globalThis.fetch = wire.fetch;
      await mountHost('dsh-llm-deepseek-api-key',{baseURL:wire.baseURL,apiKeyEnv:'CHATPET_C12_MODEL_KEY'});
    } else ctx.llm.registerAdapter([provider],new Fixture());
    assert.deepEqual(ctx.llm.listProviders().map(row=>row.id),[provider]);
    // A real, deliberately inactive root engine makes service replacement observable.
    const {BasicCompactionEngine} = await load('dsh-compaction-basic');
    const globalEngine = await ctx.plugin(BasicCompactionEngine,{auto:false});
    const original = value => value?.[Symbol.for('cordis.original')] ?? value;
    const rootEngine = original(ctx.get('compaction'));
    assert.ok(rootEngine instanceof BasicCompactionEngine);
    await ctx.plugin(await import(pathToFileURL(corePath)),{cwd:root,dataDir:join(root,'.chatpet/data/core'),
      scopeId:'fixture',companionId:'fish',ownerActorId:'owner',displayName:'C3',character:'合成伙伴',
      ...(memoryEnabled ? {memory:{dataDir:join(root,'.chatpet/data/memory'),python:join(repo,'.venv/bin/python')}} : {})});
    const host=ctx.petCore, workspace=await ctx.workspaceRegistry.create(root,'C3');
    const req=id=>host.operator.request(id);
    function ok(result) { assert.ok(result.ok,result.error?.code); return result.value; }
    const prefs=ok(await host.services.preferences.read(req('read'),{}));
    const saved=ok(await host.services.preferences.save(req('bind'),{expectedRevision:prefs.revision,
      conversation:prefs.conversation,workspace:{id:workspace.id,path:root,title:'C3'}}));
    ok(await host.services.workspace.initialize(req('init'),{expectedPreferencesRevision:saved.revision}));
    if (memoryEnabled) await ctx.plugin(await fromPackage('dist/src/memory/plugin.js'));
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
    if (!memoryEnabled) ctx.llm.stream = options => {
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
      const handle=await ctx.agents.create({sessionId,agentOptions,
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
    if (wire) {
      await exerciseWithdrawal({ctx,host,workspace,root,wire,open,send,agentOptions,load,fromPackage});
      return;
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
        if (input.system) assert.deepEqual(messages[0],input.system);
        assertToolPairs(messages.slice(0,-1),expected);
        assert.ok(!JSON.stringify(messages).includes('SYNTHETIC data '));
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
  } finally {
    try { await ctx.fiber.dispose(); }
    finally { globalThis.fetch = originalFetch; }
  }
}

function assertToolPairs(messages, original = messages) {
  const calls = list => list.filter(m=>m.role==='assistant').flatMap(m=>m.content.filter(b=>b.type==='tool-call'));
  const results = list => list.filter(m=>m.role==='tool');
  assert.deepEqual(calls(messages).map(b=>b.id),calls(original).map(b=>b.id));
  assert.deepEqual(results(messages).map(m=>m.toolCallId),results(original).map(m=>m.toolCallId));
  assert.deepEqual(calls(messages).map(b=>b.id).toSorted(),results(messages).map(m=>m.toolCallId).toSorted());
  for (const block of calls(messages)) assert.deepEqual(JSON.parse(block.arguments),{});
  for (const message of results(messages)) assert.match(message.content.map(b=>b.text).join(''),/内容已省略/);
}

// The real DeepSeek adapter serializes every request and calls the synthetic endpoint.
// Memory retains its own loopback transport. All other outbound fetches fail the test.
function captureModelPosts(originalFetch) {
  const baseURL = 'http://c12-model.invalid', posts = [], replies = new Map();
  let summarize = () => summary;
  return {
    baseURL,posts,
    tool(session,name,input) {
      assert.ok(!replies.has(session));
      replies.set(session,{name,input,id:'fixture_' + posts.length});
    },
    setSummary(generator) { summarize = generator; },
    async fetch(input,init) {
      const url = new URL(input.url ?? input);
      if (url.origin !== baseURL) {
        assert.equal(url.hostname,'127.0.0.1','拒绝非回环请求');
        return originalFetch(input,{...init,redirect:'error'});
      }
      assert.equal(url.pathname,'/v1/messages');
      assert.equal(init.method,'POST');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('x-api-key'),'SYNTHETIC_C12');
      const session = headers.get('x-deepseek-harness-session-id');
      const compaction = headers.get('x-deepseek-harness-compact') === '1';
      const body = JSON.parse(init.body);
      posts.push({session,compaction,body});
      const reply = compaction ? {text:await summarize(session)} : replies.get(session) ?? {text:'我的合成回复。'};
      if (!compaction) replies.delete(session);
      return new Response(scriptedSSE(reply,body.model),{headers:{'content-type':'text/event-stream'}});
    },
  };
}

function wireBlocks(post) { return post.body.messages.flatMap(message=>message.content); }
function hasCheckpoint(post,text) {
  const blocks = wireBlocks(post);
  return blocks.some((block,index) => block.text?.endsWith('<compacted-summary>') &&
    blocks[index+1]?.text === text && blocks[index+2]?.text === '</compacted-summary>');
}

async function exerciseWithdrawal({ctx,host,workspace,root,wire,open,send,agentOptions,load,fromPackage}) {
  const preset = 'chatpet-companion-face', first = await open(preset,'c12-face'), other = await open(preset,'c12-other');
  const agent = first.agent;
  const original = value => value?.[Symbol.for('cordis.original')] ?? value;
  assert.equal(original(ctx.agentPresets.serviceFor(agent,'compaction')),
    original(ctx.agentPresets.serviceFor(other.agent,'compaction')));
  const req = label => host.operator.request('c12-' + label);
  const port = host.native.memory.connection;
  const store = host.workspace.runtime.store;
  const {digest} = await fromPackage('dist/src/core/storage.js');
  const {defineTool} = await load('dsh-tools');
  let reviewHook;
  ctx.tools.register(defineTool({
    name:'read_review_dialogue',description:'合成回顾对话',parameters:{query:{type:'string'}},
    output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},
    execute:async () => {
      await reviewHook?.();
      return 'SYNTHETIC_PRIVATE_REVIEW_RESULT';
    },
  }));
  async function thresholds(memorySummaryTurns) {
    const expectedSettings = host.workspace.companionConfiguration();
    const saved = await host.services.workspace.saveCompanion(req('threshold-' + memorySummaryTurns),{workspaceId:workspace.id,expectedSettings,
      settings:{...expectedSettings,memorySummaryTurns,memorySummaryIdleMinutes:null,memorySummaryMinimumMinutes:10}});
    assert.ok(saved.ok,saved.error?.code);
  }
  await thresholds(null);
  const label = n => 'C12_OWNER_TURN_' + n;
  const fact = '合成事实是青色日历要在周五归档。';
  const input = n => label(n) + ' ' + (n === 1 ? fact : '') + ' 这是为了区分各轮的合成对话。'.repeat(25);
  const modelSummary = '我记得主人说过青色日历的安排。';
  wire.setSummary(() => modelSummary);
  async function withTool(handle,name,args,text) {
    wire.tool(handle.id,name,args);
    const events = await send(handle,text);
    const result = events.find(event=>event.type==='tool/result' && event.data.message.toolName===name) ??
      events.find(event=>event.type==='tool/result');
    assert.ok(result && !result.data.message.isError,JSON.stringify(result?.data.message));
    return result.data.message.content.map(block=>block.text??'').join('\n');
  }
  const saved = JSON.parse(await withTool(agent,'pet_memory_remember',{content:fact,evidence_quotes:[fact]},input(1)));
  assert.ok(saved.memoryId && saved.revision);
  await withTool(agent,'pet_memory_read',{memory_id:saved.memoryId},input(2));
  await withTool(agent,'read_review_dialogue',{query:'SYNTHETIC_PRIVATE_REVIEW_QUERY'},input(3));
  const filePath = join(root,'c12-write-parameter.txt');
  await withTool(agent,'write',{file_path:filePath,content:'SYNTHETIC_PRIVATE_WRITE_BODY'},input(4));
  for (let turn = 5; turn <= 8; turn++) await send(agent,input(turn));

  const session = agent.session;
  const before = [...session.surface.nodes], originals = before.map(seq=>session.eventAt(seq));
  const ownerNodes = originals.filter(event=>event.type==='user/message' && event.data.source.kind==='user');
  assert.equal(ownerNodes.length,8);
  assert.ok(originals.some(event=>event.type==='user/message' && event.data.source.kind==='chatpet-recall'));
  assert.ok(!wire.posts.some(row=>row.compaction));
  await thresholds(8);
  const head = await until(async () => (await port.call('recall',{query:modelSummary,limit:40,include_recent:true}))
    .records.find(record=>record.memory.content===modelSummary && record.memory.metadata.material_id),
    '已写入材料');
  assert.equal(head.memory.metadata.template,'companion-1');
  assert.deepEqual(session.surface.nodes,before);
  const prepared = wire.posts.filter(row=>row.session===agent.id && row.compaction);
  assert.equal(prepared.length,1);
  const preparedBlocks = wireBlocks(prepared[0]);
  const invocations = preparedBlocks.filter(block=>block.type==='tool_use');
  const results = preparedBlocks.filter(block=>block.type==='tool_result');
  const toolNames = ['pet_memory_remember','pet_memory_read','read_review_dialogue','write'];
  assert.deepEqual(invocations.map(block=>block.name),toolNames);
  assert.deepEqual(results.map(block=>block.tool_use_id),invocations.map(block=>block.id));
  for (const [i,block] of invocations.entries()) {
    assert.deepEqual(block.input,{});
    assert.match(JSON.stringify(results[i].content),new RegExp(block.name+'.*内容已省略'));
  }
  const preparedText = JSON.stringify(prepared[0].body.messages);
  for (const secret of [saved.memoryId,'SYNTHETIC_PRIVATE_REVIEW_QUERY','SYNTHETIC_PRIVATE_REVIEW_RESULT',filePath,'SYNTHETIC_PRIVATE_WRITE_BODY'])
    assert.ok(!preparedText.includes(secret),secret);
  assert.ok(preparedText.includes('我' + '的合成回复。') && preparedText.includes(fact));
  for (let n = 1; n <= 8; n++) assert.equal(preparedText.includes(label(n)),n <= 4,label(n));

  const landed = await send(agent,'C12_OWNER_TURN_9');
  const checkpoint = landed.find(event=>event.type==='compaction/summary');
  assert.ok(checkpoint);
  assert.equal(checkpoint.data.llmStreamCall,undefined);
  for (const event of ownerNodes.slice(0,4)) assert.ok(checkpoint.data.shadowedSeqs.includes(event.seq));
  for (const event of ownerNodes.slice(4)) assert.ok(session.surface.nodes.includes(event.seq));
  assert.ok(!session.surface.nodes.some(seq=>ownerNodes.slice(0,4).some(event=>event.seq===seq)));
  assert.equal(wire.posts.filter(row=>row.session===agent.id && row.compaction).length,1);
  assert.ok(hasCheckpoint(wire.posts.findLast(row=>row.session===agent.id),modelSummary));
  await until(() => store.get('native-summary-memory',digest([agent.id,checkpoint.seq]))===head.memory.id,'检查点绑定已写入材料');

  const replacement = landed.find(event=>event.type==='user/message' && event.data.source.compactionId===checkpoint.data.compactionId);
  assert.ok(replacement);
  const oldPrice = ctx.tokenMeter.measure(session).nodes.find(node=>node.seq===replacement.seq)?.heuristicTokens;
  assert.ok(oldPrice > 0);
  function balance() {
    const projection = ctx.sessionProjections.stateOf(session,'contextBreakdown');
    const measured = ctx.tokenMeter.measure(session);
    return {seq:session.seq, gap:projection.surfaceTokens-measured.nodes.reduce((sum,node)=>sum+node.heuristicTokens,0),
      estimates:new Map(measured.nodes.map(node=>[node.seq,node.heuristicTokens]))};
  }
  let observedRetirement = false;
  const unobserve = ctx.on('agent/request',async ({agent:current},next) => {
    if (current.id!==agent.id) return next();
    const before = balance();
    const config = await next();
    const replacements = session.snapshotEvents().slice(before.seq)
      .filter(event=>event.type==='system/message' && event.surfaceOp?.op==='replace');
    if (replacements.some(event=>event.surfaceOp.startSeq===replacement.seq)) {
      const unmetered = replacements.reduce((sum,event)=>sum+(before.estimates.get(event.surfaceOp.startSeq)??0),0);
      assert.equal(balance().gap-before.gap,unmetered);
      assert.ok(unmetered>=oldPrice);
      observedRetirement = true;
    }
    return config;
  },{prepend:true});
  reviewHook = async () => {
    const removed = JSON.parse(await withTool(other.agent,'pet_memory_forget',{
      memory_id:saved.memoryId,expected_version:saved.revision,
    },'请撤回合成的青色日历安排。'));
    assert.equal(removed.state,'settled');
    const recalled = await port.call('recall',{query:fact,limit:40,include_recent:true});
    assert.ok(!recalled.records.some(row=>[saved.memoryId,head.memory.id].includes(row.memory.id)));
  };
  const offset = wire.posts.length;
  wire.tool(agent.id,'read_review_dialogue',{query:'检查下一步前的撤回'});
  const retired = await send(agent,'继续聊。');
  reviewHook = undefined;
  unobserve();
  assert.ok(observedRetirement);
  const twoRequests = wire.posts.slice(offset).filter(row=>row.session===agent.id);
  assert.equal(twoRequests.length,2);
  assert.ok(hasCheckpoint(twoRequests[0],modelSummary));
  assert.ok(!hasCheckpoint(twoRequests[1],modelSummary));
  const removal = retired.find(event=>event.type==='system/message' && event.surfaceOp?.startSeq===replacement.seq);
  assert.deepEqual(removal?.surfaceOp,{op:'replace',startSeq:replacement.seq,endSeq:replacement.seq});
  assert.deepEqual(removal.sourceEventSeqs,[replacement.seq]);
  assert.ok(!retired.some(event=>event.type==='compaction/prune' && event.data.shadowedSeqs.includes(replacement.seq)));
  assert.ok(!hasCheckpoint(wire.posts.findLast(row=>row.session===agent.id),modelSummary));
  const measured = ctx.tokenMeter.measure(session);
  assert.equal(measured.nodes.find(node=>node.seq===removal.seq)?.tokens,0);
  assert.ok(!measured.nodes.some(node=>node.seq===replacement.seq));
  assert.ok(balance().gap>=oldPrice);
  assert.ok(await ctx.sessions.flush(session));
  await first.dispose();
  const reopened = await ctx.agents.resume({resumeSessionId:agent.id,agentOptions,
    setup:scope=>ctx.agentPresets.mount(scope,preset).then(()=>{})});
  try {
    assert.notEqual(reopened.agent.session,session);
    assert.deepEqual(reopened.agent.session.eventAt(removal.seq)?.surfaceOp,removal.surfaceOp);
    await send(reopened.agent,'我刚才说过什么？');
    assert.ok(!hasCheckpoint(wire.posts.findLast(row=>row.session===agent.id),modelSummary));
  } finally { await reopened.dispose(); await other.dispose(); }
}

// The portable gate exercises the release SDK and durable store without a desktop host.
async function testSummary(t) {
  const {Context} = await import('@deepseek-ai/cordis');
  const {IMAGE_OFFLOAD_REQUIRED_CODE, LlmError} = await import('@deepseek-ai/dsh-llm');
  const {BasicCompactionEngine} = await import('@deepseek-ai/dsh-compaction-basic');
  for (const method of ['compactIfNeeded','compactRegion']) assert.equal(typeof BasicCompactionEngine.prototype[method],'function');
  const {CompanionCompactionEngine, readCompanionTemplate} = await import('../../dist/src/core/companion-compaction.js');
  const {CoreStore,digest} = await import('../../dist/src/core/storage.js');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'her-world-c3-summary-')));
  const store = new CoreStore(dir), ctx = new Context();
  const selection = {provider:'sample',model:'chat'}, sessionId = 'synthetic-face';
  const binding = {path:dir,workspaceId:'fixture',storageId:'fixture-bank',generation:1};
  const usage = {inputTokens:100,outputTokens:10};
  const user = {id:'owner-message',role:'user',source:{kind:'user'},content:[{type:'text',text:'主人说要看合成画册。'}]};
  const requests = [], events = [{seq:0,type:'user/message',surfaceOp:'append',data:user}];
  let finish = {kind:'stop'}, blocks = [{type:'text',text:summary}];
  const agent = {session:{id:sessionId,requestHeader:()=>({config:selection}),snapshotEvents:()=>events,
    surface:{nodes:[0]},eventAt:seq=>events[seq],deriveEventMessage:event=>event.data,
    toolHistory:()=>[]},options:{provider:'unused',model:'other'}};
  const input = {messages:[user],tools:[]};
  const memory = {connection:{validateEach:async items=>Object.fromEntries(items.map(({key})=>[key,'eligible']))}};
  store.put('native-user-source',digest([sessionId,user.id]),'fixture-owner-source');
  t.after(async()=>{await ctx.fiber.dispose();store.close();rmSync(dir,{recursive:true,force:true});});
  await ctx.plugin(scope=>{
    scope.provide('sessions',{});
    scope.provide('tokenMeter',{});
    scope.provide('petCore',{workspace:{runtime:{store},homeScope:()=>binding},
      native:{memoryFor:()=>memory}});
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

async function testCheckpointSources(t) {
  const {Session} = await import('@deepseek-ai/dsh-session');
  const {createUserMessage} = await import('@deepseek-ai/dsh-llm');
  const {recordCompactionSources,withdrawCompactionCheckpoints} = await import('../../dist/src/core/companion-sources.js');
  const {CoreStore,digest} = await import('../../dist/src/core/storage.js');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'her-world-c12-sources-')));
  const store = new CoreStore(dir), session = Session.create('c12-source-proof');
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const binding = {path:dir,workspaceId:'fixture',storageId:'fixture-bank',generation:1};
  const revoked = new Set();
  const memory = {connection:{validateEach:async items=>Object.fromEntries(items.map(({key,sources})=>
    [key,sources.some(source=>revoked.has(source.id))?'ineligible':'eligible']))}};
  let enabled = true;
  const host = {workspace:{runtime:{store},homeScope:()=>binding},native:{memoryFor:()=>enabled?memory:undefined}};
  const agent = {id:session.id,session};
  const body = '我和主人说起了合成书架。';
  const text = value => [{type:'text',text:value}];

  function ownerInput(turn, words) {
    session.append('turn/start',{turn});
    const message = createUserMessage({source:{kind:'user'},content:text(words)});
    const node = session.append('user/message',message,{surfaceOp:'append'});
    session.append('turn/end',{turn,reason:{kind:'completed'}});
    const source = {id:'input-' + turn,revision:'1'};
    store.put('native-user-source',digest([session.id,message.id]),source.id);
    return {node,source};
  }

  function compact(input, compactionId, withReceipt) {
    const start = session.append('compaction/start',{compactionId,turn:null});
    const span = {start:input.node.seq,end:input.node.seq};
    const summary = session.append('compaction/summary',{compactionId,summary:text(body),shadowedRange:span,
      shadowedSeqs:[input.node.seq],shadowedTokenCount:80,provider:'fixture',model:'chat'});
    const message = createUserMessage({source:{kind:'compact-checkpoint',compactionId},content:text(body)});
    const checkpoint = session.append('user/message',message,{surfaceOp:{op:'replace',startSeq:span.start,endSeq:span.end},
      sourceEventSeqs:[start.seq,summary.seq,input.node.seq]});
    session.append('compaction/end',{compactionId,turn:null});
    if (withReceipt) recordCompactionSources(store,session,compactionId,{seqs:[input.node.seq],
      sources:[input.source],storageId:binding.storageId,contentDigest:digest(body)});
    return checkpoint;
  }

  const modernInput = ownerInput(1,'最早的合成书架安排已经作废。');
  const modern = compact(modernInput,'fixture-modern-summary',true);
  const oldInput = ownerInput(2,'独立说一次新的合成书架安排。');
  const old = compact(oldInput,'fixture-old-summary',false);
  const repeated = ownerInput(3,'最早的合成书架安排已经作废。');
  revoked.add(modernInput.source.id);
  const before = session.seq;
  session.append('turn/start',{turn:4});
  session.append('step/start',{turn:4,step:1});
  await withdrawCompactionCheckpoints(host,agent,4,1,()=>true);
  const removed = session.snapshotEvents().slice(before).filter(event=>event.type==='system/message');
  assert.deepEqual(removed.map(event=>event.surfaceOp),[{op:'replace',startSeq:modern.seq,endSeq:modern.seq}]);
  assert.equal(session.deriveEventMessage(removed[0]),null);
  assert.ok(session.surface.nodes.includes(old.seq) && session.surface.nodes.includes(repeated.node.seq));

  enabled = false;
  await withdrawCompactionCheckpoints(host,agent,4,1,()=>true);
  const hidden = session.snapshotEvents().at(-1);
  assert.equal(hidden.type,'system/message');
  assert.deepEqual(hidden.surfaceOp,{op:'replace',startSeq:old.seq,endSeq:old.seq});
  assert.ok(session.surface.nodes.includes(repeated.node.seq),'独立重提保留原话');
}
