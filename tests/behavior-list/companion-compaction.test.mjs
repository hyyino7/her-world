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
import {until} from '../../scripts/measure/lib/confinement.mjs';
import {createSession,installSessionServices} from '../../dist/tests/support/session.js';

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
  assert.equal(hostRequire('./package.json').version,'0.3.0-rc.1');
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
      await mountHost('dsh-attachment-local',{dshHome:join(dir,'dsh')});
      await mountHost('dsh-compaction-image-offload');
      await mountHost('dsh-deepseek-auth');
      await mountHost('dsh-llm-deepseek-api-key',{baseURL:wire.baseURL,apiKeyEnv:'CHATPET_C12_MODEL_KEY',models:[
        {id:'deepseek-flash',inputModalities:['text','image'],toolUpdate:'addition-only'},
        {id:'c12-narrow',contextWindow:110_000},
      ]});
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
    async function send(agent,text,expected = 'completed',extra = []) {
      const begin=agent.session.seq;
      agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text},...extra]}));
      await agent.whenIdle();
      const events=agent.session.snapshotEvents().slice(begin);
      const reason=events.findLast(e=>e.type==='turn/end')?.data.reason;
      assert.equal(reason?.kind,expected,JSON.stringify(reason));
      return events;
    }
    if (wire) {
      await exerciseWithdrawal({ctx,host,workspace,root,wire,open,send,agentOptions,load,fromPackage});
      await exerciseBackgroundMaterials({ctx,host,workspace,wire,open,send});
      await exerciseSpanChanges({ctx,host,workspace,wire,open,send,longFile});
      await exerciseWithdrawalTiming({ctx,host,workspace,wire,open,send,fromPackage});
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
    respond(session,reply) {
      assert.ok(!replies.has(session));
      replies.set(session,reply);
    },
    setSummary(generator) { summarize = generator; },
    async fetch(input,init) {
      const url = new URL(input.url ?? input);
      if (url.origin !== baseURL) {
        assert.equal(url.hostname,'127.0.0.1','拒绝非回环请求');
        return originalFetch(input,{...init,redirect:'error'});
      }
      if (url.pathname === '/v1/files') return Response.json({error:{message:'fixture only supports inline images'}},{status:404});
      assert.equal(url.pathname,'/v1/messages');
      assert.equal(init.method,'POST');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('x-api-key'),'SYNTHETIC_C12');
      const session = headers.get('x-deepseek-harness-session-id');
      const compaction = headers.get('x-deepseek-harness-compact') === '1';
      const body = JSON.parse(init.body);
      posts.push({session,compaction,body});
      const queued = replies.get(session);
      if (!compaction) replies.delete(session);
      const reply = compaction ? {text:await summarize(session)} :
        typeof queued === 'function' ? await queued({session,compaction,body}) : queued ?? {text:'我的合成回复。'};
      if (reply instanceof Response) return reply;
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

async function batchThreshold(host,workspace,key,turns) {
  const expectedSettings = host.workspace.companionConfiguration();
  const result = await host.services.workspace.saveCompanion(host.operator.request(key),{
    workspaceId:workspace.id,expectedSettings,settings:{...expectedSettings,memorySummaryTurns:turns,
      memorySummaryIdleMinutes:null,memorySummaryMinimumMinutes:10},
  });
  assert.ok(result.ok,result.error?.code);
}

async function exerciseWithdrawal({ctx,host,workspace,root,wire,open,send,agentOptions,fromPackage}) {
  const preset = 'chatpet-companion-face', other = await open(preset,'c12-other');
  let first = await open(preset,'c12-face'), agent = first.agent;
  const original = value => value?.[Symbol.for('cordis.original')] ?? value;
  assert.equal(original(ctx.agentPresets.serviceFor(agent,'compaction')),
    original(ctx.agentPresets.serviceFor(other.agent,'compaction')));
  const port = host.native.memory.connection;
  const store = host.workspace.runtime.store;
  const {digest} = await fromPackage('dist/src/core/storage.js');
  const readPath = join(root,'SYNTHETIC_PRIVATE_REVIEW_QUERY.txt');
  writeFileSync(readPath,'SYNTHETIC_PRIVATE_REVIEW_RESULT');
  await batchThreshold(host,workspace,'c12-threshold-hold',null);
  const label = n => 'C12_OWNER_TURN_' + n;
  const fact = '合成事实是青色日历要在周五归档。';
  const friend = '主人转述小王说「合成纸袋要留在书房」。';
  const input = n => label(n) + ' ' + (n === 1 ? fact : n === 2 ? friend : '') + ' 这是为了区分各轮的合成对话。'.repeat(25);
  const modelSummary = '我记得主人说过青色日历的安排。' + friend;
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
  const withdrawal = await rawWithdrawal(port,label(1));
  await withTool(agent,'pet_memory_read',{memory_id:saved.memoryId},input(2));
  assert.match(await withTool(agent,'read',{file_path:readPath},input(3)),/SYNTHETIC_PRIVATE_REVIEW_RESULT/);
  const filePath = join(root,'c12-write-parameter.txt');
  await withTool(agent,'write',{file_path:filePath,content:'SYNTHETIC_PRIVATE_WRITE_BODY'},input(4));
  for (let turn = 5; turn <= 8; turn++) await send(agent,input(turn));

  let session = agent.session;
  const before = [...session.surface.nodes], originals = before.map(seq=>session.eventAt(seq));
  const ownerNodes = originals.filter(event=>event.type==='user/message' && event.data.source.kind==='user');
  assert.equal(ownerNodes.length,8);
  assert.ok(originals.some(event=>event.type==='user/message' && event.data.source.kind==='chatpet-recall'));
  assert.ok(!wire.posts.some(row=>row.compaction));
  await batchThreshold(host,workspace,'c12-threshold-prepare',8);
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
  const toolNames = ['pet_memory_remember','pet_memory_read','read','write'];
  assert.deepEqual(invocations.map(block=>block.name),toolNames);
  assert.deepEqual(results.map(block=>block.tool_use_id),invocations.map(block=>block.id));
  for (const [i,block] of invocations.entries()) {
    assert.deepEqual(block.input,{});
    assert.match(JSON.stringify(results[i].content),new RegExp(block.name+'.*内容已省略'));
  }
  const preparedText = JSON.stringify(prepared[0].body.messages);
  for (const secret of [saved.memoryId,'SYNTHETIC_PRIVATE_REVIEW_QUERY','SYNTHETIC_PRIVATE_REVIEW_RESULT',filePath,'SYNTHETIC_PRIVATE_WRITE_BODY'])
    assert.ok(!preparedText.includes(secret),secret);
  assert.ok(preparedText.includes('我的合成回复。') && preparedText.includes(fact) && preparedText.includes(friend));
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

  const openCheckpointSession = id => ctx.agents.resume({resumeSessionId:id,agentOptions,
    setup:scope=>ctx.agentPresets.mount(scope,preset).then(()=>{})});
  assert.ok(await ctx.sessions.flush(session));
  await first.dispose();
  first = await openCheckpointSession(agent.id);
  agent = first.agent;
  assert.notEqual(agent.session,session);
  session = agent.session;
  const attribution = '我记得青色日历是主人说的，纸袋留在书房是小王说的。';
  wire.respond(agent.id,post => {
    assert.ok(hasCheckpoint(post,modelSummary));
    return {text:attribution};
  });
  const attributed = await send(agent,'关于日历和纸袋，分别是谁说的？');
  assert.ok(attributed.some(event=>event.type==='assistant/message' && event.data.message.content.some(part=>part.text===attribution)));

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
  wire.respond(agent.id, async () => {
    const removed = JSON.parse(await withTool(other.agent,'pet_memory_forget',withdrawal,
      '请撤回合成的青色日历原话。'));
    assert.equal(removed.state,'settled');
    const recalled = await port.call('recall',{query:fact,limit:40,include_recent:true});
    assert.ok(!recalled.records.some(row=>[saved.memoryId,head.memory.id].includes(row.memory.id)));
    return {name:'read',input:{file_path:readPath},id:'fixture-before-retirement'};
  });
  const offset = wire.posts.length;
  const retired = await send(agent,'继续聊。');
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
  const reopened = await openCheckpointSession(agent.id);
  try {
    assert.notEqual(reopened.agent.session,session);
    assert.deepEqual(reopened.agent.session.eventAt(removal.seq)?.surfaceOp,removal.surfaceOp);
    await send(reopened.agent,'我刚才说过什么？');
    assert.ok(!hasCheckpoint(wire.posts.findLast(row=>row.session===agent.id),modelSummary));
  } finally { await reopened.dispose(); await other.dispose(); }
}

async function exerciseBackgroundMaterials({ctx,host,workspace,wire,open,send}) {
  const store = host.workspace.runtime.store, port = host.native.memory.connection;
  const preset = 'chatpet-companion-face', handles = [];
  const release = Promise.withResolvers();
  const summaryFor = agent => '我接着整理合成记录 ' + agent.id + '。';
  const receipts = new Map();
  function state(agent,expected) {
    return until(()=>{
      const row = store.get('companion-compaction-material',agent.id);
      return row?.state===expected && row;
    },agent.id+' 材料状态 '+expected,10000);
  }
  const summaries = agent => agent.session.snapshotEvents().filter(event=>event.type==='compaction/summary');
  const requests = agent => wire.posts.filter(row=>row.session===agent.id && !row.compaction);
  function ownsCheckpoint(agent,other) {
    assert.ok(hasCheckpoint(requests(agent).at(-1),summaryFor(agent)));
    assert.ok(!hasCheckpoint(requests(agent).at(-1),summaryFor(other)));
  }
  await batchThreshold(host,workspace,'c12-background-hold',null);
  try {
    for (const id of ['c12-background-a','c12-background-b']) handles.push(await open(preset,id));
    const [a,b] = handles.map(handle=>handle.agent);
    const service = agent => {
      const value = ctx.agentPresets.serviceFor(agent,'compaction');
      return value[Symbol.for('cordis.original')] ?? value;
    };
    assert.equal(service(a),service(b));
    for (const agent of [a,b]) {
      for (let turn = 1; turn <= 5; turn++)
        await send(agent,agent.id+' 第 '+turn+' 轮。'+'这是为了验收等待与替换的合成对话。'.repeat(25));
    }
    wire.setSummary(async session => {
      if (session===a.id) await release.promise;
      return summaryFor({id:session});
    });
    await batchThreshold(host,workspace,'c12-background-prepare',5);
    await until(()=>wire.posts.some(row=>row.session===a.id && row.compaction),'等待后台模型请求',10000);
    const count = requests(a).length;
    let timeout;
    try {
      await Promise.race([send(a,'材料未就绪时主人开口。'),new Promise((_,reject)=>{
        timeout = setTimeout(()=>reject(Error('后台模型调用挡住了新一轮聊天')),5000);
      })]);
      assert.equal(requests(a).length,count+1);
      assert.equal(summaries(a).length,0);
      assert.equal(store.get('companion-compaction-material',a.id),undefined);
    } finally { clearTimeout(timeout); release.resolve(); }
    for (const agent of [a,b]) receipts.set(agent.id,await state(agent,'ready'));
    assert.notEqual(receipts.get(a.id).memoryId,receipts.get(b.id).memoryId);
    const visibleOwnerMessages = agent => agent.session.surface.nodes.filter(seq => {
      const event = agent.session.eventAt(seq);
      return event?.type==='user/message' && event.data.source.kind==='user';
    });
    const originalA = visibleOwnerMessages(a);
    assert.equal(originalA.length,6);

    let rejected = false;
    const stop = ctx.on('agent/pre-step',async ({agent},next) => {
      const decision = await next();
      if (agent.id!==a.id) return decision;
      assert.equal(decision.kind,'enter');
      assert.equal(summaries(a).length,1,'拒绝前已追加替换');
      rejected = true;
      return {kind:'reject'};
    },{prepend:true});
    try { await send(a,'落下以后拒绝本步。','blocked'); }
    finally { stop(); }
    assert.ok(rejected);
    assert.equal(requests(a).length,count+1);
    assert.equal(summaries(a)[0].data.llmStreamCall,undefined);
    assert.deepEqual(visibleOwnerMessages(a),originalA.slice(1),'延迟落下后保留五轮');
    assert.equal(summaries(b).length,0);

    await Promise.all([send(a,'拒绝后继续甲会话。'),send(b,'继续乙会话。')]);
    for (const [agent,other] of [[a,b],[b,a]]) {
      ownsCheckpoint(agent,other);
      const material = await state(agent,'landed');
      assert.equal(material.id,receipts.get(agent.id).id);
      assert.equal(material.memoryId,receipts.get(agent.id).memoryId);
      assert.equal(summaries(agent).length,1);
      assert.equal(summaries(agent)[0].data.compactionId,material.compactionId);
      assert.equal(wire.posts.filter(row=>row.session===agent.id && row.compaction).length,1);
      const {records} = await port.call('recall',{query:summaryFor(agent),include_recent:true,limit:50});
      const saved = records.filter(record=>record.memory.metadata.material_id===material.id);
      assert.deepEqual(saved.map(record=>[record.memory.id,record.memory.metadata.native_session]),[[material.memoryId,agent.id]]);
    }
  } finally {
    release.resolve();
    await Promise.all(handles.map(handle=>handle.dispose()));
  }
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
  await installSessionServices(ctx);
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
  const {Session} = await import('@deepseek-ai/dsh-session-store');
  const {createUserMessage} = await import('@deepseek-ai/dsh-llm');
  const {recordCompactionSources,withdrawCompactionCheckpoints} = await import('../../dist/src/core/companion-sources.js');
  const {CoreStore,digest} = await import('../../dist/src/core/storage.js');
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'her-world-c12-sources-')));
  const store = new CoreStore(dir), session = createSession('c12-source-proof');
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  let binding = {path:dir,workspaceId:'fixture',storageId:'fixture-bank',generation:1};
  const revoked = new Set();
  let switchAwayAndBack = false;
  const memory = {connection:{validateEach:async items=>{
    if (switchAwayAndBack) binding = {...binding,generation:binding.generation+2};
    return Object.fromEntries(items.map(({key,sources})=>[key,sources.some(source=>revoked.has(source.id))?'ineligible':'eligible']));
  }}};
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

  session.append('step/end',{turn:4,step:1});
  session.append('turn/end',{turn:4,reason:{kind:'completed'}});
  const after = compact(ownerInput(5,'合成绑定换回原工作区。'),'fixture-aba-summary',true);
  session.append('turn/start',{turn:6});
  session.append('step/start',{turn:6,step:2});
  enabled = true;
  switchAwayAndBack = true;
  await withdrawCompactionCheckpoints(host,agent,6,2,()=>true);
  assert.deepEqual(session.snapshotEvents().at(-1).surfaceOp,{op:'replace',startSeq:after.seq,endSeq:after.seq});
}
async function exerciseWithdrawalTiming({ctx,host,workspace,wire,open,send,fromPackage}) {
  const preset = 'chatpet-companion-face';
  const store = host.workspace.runtime.store;
  const port = host.native.memory.connection;
  const forgetter = await open(preset,'c12-timing-forget');
  async function tool(agent,name,args,text) {
    wire.tool(agent.id,name,args);
    const events = await send(agent,text);
    const result = events.find(event=>event.type==='tool/result');
    assert.ok(result && !result.data.message.isError,JSON.stringify(result?.data.message));
    return JSON.parse(result.data.message.content.map(block=>block.text??'').join(''));
  }
  async function find(content) {
    return (await port.call('recall',{query:content,limit:40,include_recent:true})).records
      .find(record=>record.memory.content===content && record.memory.metadata.material_id);
  }

  try {
    for (const timing of ['before-inference','before-write','before-landing','overflow','switch','disconnect']) {
      await batchThreshold(host,workspace,'c12-timing-hold-' + timing,null);
      const handle = await open(preset,'c12-timing-' + timing);
      try {
        const {agent} = handle;
        const label = 'C12-' + timing;
        const fact = label + ' 说过要给纸飞机编号。';
        const detail = label + ' 也提到了应该保留的独立安排。';
        const modelSummary = '我接着聊合成安排 ' + label + '。';
        const padding = ' 这是合成文字，方便识别最近留下的原话。'.repeat(25);
        const saved = await tool(agent,'pet_memory_remember',{content:fact,evidence_quotes:[fact]},fact+padding);
        assert.ok(saved.memoryId && saved.revision);
        const withdrawal = await rawWithdrawal(port,fact);
        await send(agent,detail+padding);
        for (let n = 3; n <= 6; n++) await send(agent,label+' 剩余轮次 '+n+padding);
        async function forget() {
          const removed = await tool(forgetter.agent,'pet_memory_forget',withdrawal,'请撤回这一项原话。');
          assert.equal(removed.state,'settled');
        }
        if (timing==='before-inference') await forget();
        wire.setSummary(async sessionId => {
          if (sessionId===agent.id && timing==='before-write') await forget();
          return modelSummary;
        });
        await batchThreshold(host,workspace,'c12-timing-prepare-' + timing,6);
        const expected = timing==='before-write' ? 'withheld' : 'ready';
        const material = await until(() => {
          const record = store.get('companion-compaction-material',agent.id);
          return record?.state===expected && record;
        },'材料达到 '+expected+' '+timing);
        const prepared = wire.posts.filter(row=>row.session===agent.id && row.compaction);
        assert.equal(prepared.length,1);
        const posted = JSON.stringify(prepared[0].body.messages);
        assert.ok(posted.includes(detail));
        assert.equal(posted.includes(fact),timing!=='before-inference');
        if (timing==='before-inference') {
          assert.match(posted,/这句话已撤回/);
          assert.match(posted,/这段回复依据的内容已撤回/);
        }
        assert.equal((await find(modelSummary))?.memory.metadata.material_id,expected==='ready'?material.id:undefined);
        if (timing==='before-landing') {
          await forget();
          assert.equal(await find(modelSummary),undefined);
        }

        const events = await send(agent,label+' 第七轮。');
        const checkpoint = events.find(event=>event.type==='compaction/summary');
        const landed = !['before-write','before-landing'].includes(timing);
        assert.equal(!!checkpoint,landed);
        if (timing==='before-landing')
          assert.equal(store.get('companion-compaction-material',agent.id)?.state,'discarded');
        const post = wire.posts.findLast(row=>row.session===agent.id && !row.compaction);
        assert.equal(hasCheckpoint(post,modelSummary),landed);
        const recall = wireBlocks(post).filter(block=>block.text?.includes('以下是有来源的记忆数据'));
        if (timing.startsWith('before-')) assert.ok(!JSON.stringify(recall).includes(fact));
        if (timing==='before-inference') assert.ok(!JSON.stringify(post.body.messages).includes(fact));
        assert.equal(wire.posts.filter(row=>row.session===agent.id && row.compaction).length,1);
        if (['overflow','switch','disconnect'].includes(timing)) {
          await batchThreshold(host,workspace,'c12-timing-boundary-' + timing,null);
          await exerciseRequestBoundary({ctx,agent,wire,send,forget,port,timing,fact,modelSummary});
        }
      } finally { await handle.dispose(); }
    }
    await exerciseBasicCheckpoints({ctx,host,workspace,wire,open,send,port,forgetter:forgetter.agent,tool,fromPackage});
  } finally {
    wire.setSummary(() => summary);
    await forgetter.dispose();
  }
}

async function rawWithdrawal(port, text) {
  await until(() => port.eligibilityEpoch(), '撤回补做就绪后查询原话');
  const {records} = await port.call('recall',{query:text,limit:40,include_recent:true});
  const row = records.find(record => record.memory.metadata.pet_context &&
    record.conversation?.some(line => line.role==='user' && line.text.startsWith(text)));
  assert.ok(row,'撤回测试需要可核对的原话投影');
  return {memory_id:row.memory.id,expected_version:row.memory.version};
}

async function exerciseBasicCheckpoints({ctx,host,workspace,wire,open,send,port,forgetter,tool,fromPackage}) {
  await batchThreshold(host,workspace,'c12-basic-hold',null);
  const store = host.workspace.runtime.store;
  const {digest} = await fromPackage('dist/src/core/storage.js');
  for (const route of ['life','pressure','memory-off']) {
    const isLife = route==='life';
    const handle = await open(isLife?'chatpet-companion-life':'chatpet-companion-face','c12-basic-' + route);
    try {
      const {agent} = handle;
      if (isLife) host.workspace.writeCompanionHome(host.workspace.homeScope(),undefined,{sessionId:agent.id});
      if (route==='pressure') agent.model.select({provider:'deepseek-official',model:'c12-narrow'});
      const text = '我记得主人确认过合成任务，路径 ' + route + '。';
      wire.setSummary(() => text);
      const remember = async fact => {
        await tool(agent,'pet_memory_remember',{content:fact,evidence_quotes:[fact]}, fact+' 用来保留可核对的来源。'.repeat(35));
        return rawWithdrawal(port,fact);
      };
      const withdraw = async target => {
        const result = await tool(forgetter,'pet_memory_forget',target,'撤回一条合成任务原话。');
        assert.equal(result.state,'settled');
      };
      const inside = await remember('合成任务要归到木柜。路径 ' + route + '。');
      if (route!=='pressure') {
        const engine = ctx.agentPresets.serviceFor(agent,'compaction');
        assert.ok(await engine.compactNow(agent,AbortSignal.timeout(10000)));
      } else {
        const summaries = () => agent.session.snapshotEvents().filter(event=>event.type==='compaction/summary');
        const padding = '这段合成上下文用来触发步前压力。'.repeat(2700);
        for (let n=0; n<7 && !summaries().length; n++) await send(agent,'第 '+n+' 轮。'+padding);
        assert.equal(summaries().length,1,'必须由步前压力生成检查点');
      }
      assert.equal(wire.posts.filter(row=>row.session===agent.id && row.compaction).length,1);
      const checkpoint = () => hasCheckpoint(wire.posts.findLast(row=>row.session===agent.id && !row.compaction),text);
      const summaryEvent = agent.session.snapshotEvents().findLast(event=>event.type==='compaction/summary');
      const receipt = store.get('companion-compaction-sources',digest([agent.id,summaryEvent.data.compactionId]));
      const proof = {route, candidateSize:receipt?.seqs?.length, committedSize:summaryEvent.data.shadowedSeqs.length,
        sources:receipt?.sources?.length, checkpointBeforeWithdrawal:checkpoint()};
      if (route==='memory-off') {
        const priorSources = new Set(store.get('native-session-sources',agent.id));
        host.native.setMemoryEnabledForNewSessions(false);
        try {
          await send(agent,'关闭 Memory 时的一句合成原话。');
          assert.ok(!checkpoint());
        } finally { host.native.setMemoryEnabledForNewSessions(true); }
        const sources = store.get('native-session-sources',agent.id).filter(id=>!priorSources.has(id));
        assert.ok(sources.length);
        await send(agent,'打开 Memory 之后继续。');
        assert.ok(sources.every(id=>!store.get('memory-source-work',id) && !store.get('memory-ack',id)));
        continue;
      }
      const outside = await remember('合成任务要归到铁柜。路径 ' + route + '。');
      assert.notEqual(outside.memory_id,inside.memory_id);
      await withdraw(outside);
      await send(agent,'撤回区间外的一项之后继续。');
      assert.ok(checkpoint(),JSON.stringify(proof));
      await withdraw(inside);
      const afterWithdrawal = wire.posts.length;
      // A new pressure compaction may run in this turn. Give it distinct text so
      // the assertion can identify the withdrawn checkpoint on the wire.
      wire.setSummary(() => '这是撤回后新生成的合成摘要。');
      await send(agent,'撤回区间内的一项之后继续。');
      assert.ok(!checkpoint(),route);
      for (const post of wire.posts.slice(afterWithdrawal).filter(row=>row.session===agent.id && row.compaction))
        assert.ok(!JSON.stringify(post.body.messages).includes(text),route);
    } finally { await handle.dispose(); }
  }
}

async function exerciseRequestBoundary({ctx,agent,wire,send,forget,port,timing,fact,modelSummary}) {
  if (timing==='switch') {
    const long = '这是一段为小窗口准备的合成对话。'.repeat(3200);
    for (let n = 0; n < 5; n++) await send(agent,long);
    await forget();
    const header = agent.session.requestHeader();
    const {provider} = header.config;
    const target = await ctx.llm.resolveModelInfo(provider,'c12-narrow');
    assert.equal(target.context.contextWindow,110_000);
    const proposed = {...header,config:{...header.config,model:'c12-narrow'}};
    const measured = ctx.tokenMeter.measure(agent.session,proposed).totalTokens;
    assert.ok(measured>45_000,'合成上下文需要超过切换阈值，实测 '+measured);
    agent.model.select({provider,model:'c12-narrow'});
  } else wire.respond(agent.id,async () => {
    await forget();
    if (timing==='overflow') return Response.json({error:{type:'invalid_request_error',code:'context_length_exceeded',
      message:'maximum context length exceeded'}},{status:400});
    await port.close();
    return {name:'read',input:{file_path:join(agent.session.header.cwd,'sample.txt')},id:'fixture-disconnect'};
  });
  wire.setSummary(() => '我用仍有效的合成对话继续接续。');
  const from = wire.posts.length;
  await send(agent,'验证下一次请求。');
  const requests = wire.posts.slice(from).filter(row=>row.session===agent.id);
  if (timing==='disconnect') {
    assert.equal(requests.length,2);
    assert.ok(hasCheckpoint(requests[0],modelSummary));
    assert.ok(!hasCheckpoint(requests[1],modelSummary));
    assert.ok(!requests.some(row=>row.compaction));
    return;
  }
  const summaries = requests.filter(row=>row.compaction);
  assert.ok(summaries.length>0,'没有触发实际压缩 POST '+timing);
  for (const request of summaries) {
    assert.ok(!hasCheckpoint(request,modelSummary));
    assert.ok(!JSON.stringify(request.body.messages).includes(fact));
  }
  const ordinary = requests.filter(row=>!row.compaction);
  if (timing==='overflow') {
    assert.equal(ordinary.length,2);
    assert.ok(hasCheckpoint(ordinary[0],modelSummary));
  } else {
    assert.ok(requests[0].compaction);
    assert.equal(ordinary.length,1);
    assert.equal(ordinary[0].body.model,'c12-narrow');
  }
  assert.ok(!hasCheckpoint(ordinary.at(-1),modelSummary));
}

async function exerciseSpanChanges({ctx,host,workspace,wire,open,send,longFile}) {
  const preset = 'chatpet-companion-face', handles = [];
  const store = host.workspace.runtime.store;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==','base64');
  const attachment = await ctx.attachments.saveImage({data:png,mediaType:'image/png',name:'合成测试图片'});
  const preparedText = '我记得材料里的合成对话。';
  const manualText = '我用手动整理替换了合成对话。';
  await batchThreshold(host,workspace,'c12-span-hold',null);
  try {
    for (const change of ['manual','prune','image']) {
      const handle = await open(preset,'c12-span-' + change);
      handles.push(handle);
      if (change==='prune') wire.tool(handle.agent.id,'read',{file_path:longFile});
      for (let turn = 1; turn <= 6; turn++) {
        const extra = turn===1 && change==='image' ? [{type:'image',attachment}] : [];
        const text = change+' 第 '+turn+' 轮。'+'这是用于区分冻结位置与当前投影的合成文字。'.repeat(25);
        await send(handle.agent,text,'completed',extra);
      }
    }
    wire.setSummary(() => preparedText);
    await batchThreshold(host,workspace,'c12-span-prepare',6);
    const [manual,prune,image] = handles.map(handle=>handle.agent);
    const rows = new Map();
    for (const agent of [manual,prune,image]) rows.set(agent.id,await until(()=>{
      const row = store.get('companion-compaction-material',agent.id);
      return row?.state==='ready' && row;
    },'准备改变区间 '+agent.id));
    wire.setSummary(() => manualText);
    const result = await ctx.commands.execute(manual,'/compact',[],AbortSignal.timeout(10000));
    assert.equal(result?.result.kind,'success',result?.result.text);
    const pruner = ctx.agentPresets.serviceFor(prune,'toolResultPruner');
    const pruned = pruner.pruneSession(prune.session).pruned;
    assert.ok(pruned.some(entry=>rows.get(prune.id).span.seqs.includes(entry.originalSeq)));

    const session = image.session;
    const oldNodes = [...session.surface.nodes];
    const imageNode = rows.get(image.id).span.seqs.map(seq=>session.eventAt(seq))
      .find(event=>event.type==='user/message' && event.data.content.some(part=>part.type==='image'));
    assert.ok(imageNode);
    session.append('image/offload',{targets:[{seq:imageNode.seq,imageIndexes:[0]}]});
    assert.deepEqual(session.surface.nodes,oldNodes);
    const projection = session.deriveEventMessage(imageNode);
    assert.equal(projection.id,imageNode.data.id);
    assert.ok(projection.content.some(part=>part.type==='image' && part.offloaded));

    for (const agent of [manual,prune,image]) {
      const events = await send(agent,'主人下一轮继续开口。');
      assert.ok(!events.some(event=>event.type==='compaction/summary'));
      const row = store.get('companion-compaction-material',agent.id);
      assert.equal(row.id,rows.get(agent.id).id);
      assert.equal(row.state,'discarded');
      const post = wire.posts.findLast(row=>row.session===agent.id && !row.compaction);
      assert.ok(!hasCheckpoint(post,preparedText));
    }
  } finally { await Promise.all(handles.map(handle=>handle.dispose())); }
}
