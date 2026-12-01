import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {companionPresets} from '../../src/core/companion-presets.js';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createAssistantMessage, createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import { CoreStore, digest } from '../../src/core/storage.js';
import { createCore } from '../../src/core/index.js';
import { CompanionCompactionEngine } from '../../src/core/companion-compaction.js';
import { installMemoryBatch } from '../../src/memory/batch.js';
import { MemoryConnection, type ValidationItem } from '../../src/memory/client.js';
import { NativeMemory } from '../../src/core/native/memory.js';
import { CompanionPorts } from '../../src/core/tables/companion-ports.js';

test('回顾压缩请求按原生日志结清，并在异常、取消和重启后保留', async t => {
  const kind = 'review-compaction-request', id = 'original-life-home';
  for (const scenario of ['restart', 'already-committed', 'committed-during-scan', 'truncated-at-load', 'truncated-at-scan',
    'replaced-home', 'empty', 'no-engine', 'error', 'cancel', 'no-turns']) {
    await t.test(scenario, async sub => {
      const root = mkdtempSync(join(tmpdir(), 'review-batch-'));
      let store = new CoreStore(root), stop: (() => Promise<void>) | undefined;
      sub.after(async () => { await stop?.(); store.close(); rmSync(root, {recursive:true, force:true}); });
      sub.mock.timers.enable({apis:['Date','setInterval'], now:1_800_000_000_000});
      const events: object[] = [];
      const append = (type: string, data: object, extra = {}) => {
        const seq = events.length;
        events.push({type,data,seq,time:Date.now(),...extra});
        return seq;
      };
      const summary = [{type:'text',text:'Synthetic review summary.'}];
      const compact = (compactionId: string, committed = true) => {
        append('compaction/start',{compactionId});
        const summarySeq=append('compaction/summary',{compactionId,summary,shadowedRange:{start:0,end:0},shadowedSeqs:[]});
        append('user/message',{source:{kind:'compact-checkpoint',compactionId}},
          {surfaceOp:{op:'replace',startSeq:0,endSeq:0},sourceEventSeqs:[summarySeq]});
        if (committed) append('compaction/end',{compactionId});
        return {summarySeq,summary};
      };
      const session = {id,header:{cwd:root},get seq(){return events.length;},snapshotEvents:()=>events};
      const agent = {id,session,status:'idle'};
      const ports = new CompanionPorts();
      const originalBinding = {workspaceId:'repo',path:root,storageId:'bank'};
      const otherBinding = {workspaceId:'other',path:join(root,'other'),storageId:'other-bank'};
      let binding = originalBinding, homeId = id;
      ports.register('isRunningLifeHome', sessionId=>sessionId===homeId);
      let request!: (id: string) => void, calls = 0, boundaryAtCompaction: number | undefined;
      const engine = {async compactNow(_agent: Agent, signal: AbortSignal) {
        calls++;
        boundaryAtCompaction = store.get<{afterSeq:number}>(kind,id)?.afterSeq;
        if (scenario==='error') throw Error('Synthetic engine failure');
        if (scenario==='cancel') {
          await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
          return null;
        }
        return scenario==='empty' ? null : compact('candidate');
      }};
      const ctx = {agents:{get:(key:string)=>key===id ? agent : undefined},
        get:(key:string)=>key==='workspaceRegistry'
          ? {get:(id:string)=> id===originalBinding.workspaceId ? {path:root,sessionIds:[session.id,'replacement-home']} : undefined}
          : {serviceFor:()=>scenario==='no-engine' ? undefined : engine,composedPreset:()=>companionPresets.life.id},
        on(){},effect(){},logger:()=>({warn(){}})};
      const memory = {prepare:async()=>({storageId:'bank'}),assertBinding(){}};
      const host = {native:{memoryFor:()=>memory,nativeScopeFor:(id:string)=> id===homeId ? {...binding,guest:false} : undefined,companionPorts:ports,
        registerReviewCompaction(fn: typeof request){request=fn;return {revoke:async()=>{}};}},
        workspace:{get runtime(){return {store};},status:()=>({state:'ready',target:{id:binding.workspaceId,path:binding.path}}),
          homeScope:()=>binding,readCompanionHome:()=>({sessionId:homeId}),companionConfiguration:()=>({})}};
      const install = () => installMemoryBatch(ctx as unknown as Context, host as unknown as ReturnType<typeof createCore>);
      const tick = async () => {sub.mock.timers.tick(1000);await new Promise<void>(resolve=>setImmediate(resolve));};
      const truncated = scenario==='truncated-at-load' || scenario==='truncated-at-scan';
      append('turn/end',{reason:{kind:'completed'}});
      if (truncated) for (let i=0;i<6;i++) append('turn/end',{reason:{kind:'completed'}});
      if (scenario!=='no-turns' && scenario!=='replaced-home')
        store.put('memory-batch',id,{sessionId:id,workspaceId:'repo',path:root,turns:1,lastActivity:Date.now(),lastAttempt:0});
      stop=install();
      request('missing session');
      assert.equal(store.get(kind,'missing session'),undefined);
      request(id);
      const original={version:1,sessionId:id,requestedAt:new Date().toISOString(),afterSeq:session.seq-1};
      assert.deepEqual(store.get(kind,id),original);
      if (scenario==='replaced-home') {
        binding=otherBinding;homeId='other-home';
        await tick();assert.deepEqual(store.get(kind,id),original,'Switching bindings preserves the original request');
        binding=originalBinding;homeId=id;
        await tick();assert.deepEqual(store.get(kind,id),original,'Returning to the same home preserves the request');
        homeId='replacement-home';
        await tick();assert.equal(store.get(kind,id),undefined,'Replacing the home within the binding removes the old request');
        assert.equal(calls,0);
        return;
      }
      if (scenario==='restart' || scenario==='already-committed' || scenario==='truncated-at-load') {
        await stop();stop=undefined;store.close();store=new CoreStore(root);
        assert.deepEqual(store.get(kind,id),original);
        if (scenario==='already-committed') compact('downgrade');
        else if (scenario==='restart') compact('interrupted',false);
        else events.length=1;
        stop=install();
        const expected = scenario==='already-committed' ? undefined
          : scenario==='truncated-at-load' ? {...original,afterSeq:0} : original;
        assert.deepEqual(store.get(kind,id),expected);
      }
      if (scenario==='truncated-at-scan') events.length=original.afterSeq;
      if (scenario==='committed-during-scan') compact('external');
      await tick();
      if (scenario==='cancel') { await stop();stop=undefined; }
      if (truncated) assert.equal(boundaryAtCompaction,scenario==='truncated-at-load' ? 0 : original.afterSeq-1);
      const settles = truncated || ['restart','already-committed','committed-during-scan','empty','no-engine'].includes(scenario);
      assert.deepEqual(store.get(kind,id),settles ? undefined : original);
      assert.equal(calls,truncated || ['restart','empty','error','cancel'].includes(scenario) ? 1 : 0);
      const row=store.get<{turns:number;lastSummary?:{state:string}}>('memory-batch',id);
      if (scenario==='restart') assert.deepEqual([row?.turns,row?.lastSummary?.state],[0,'withheld']);
      if (scenario==='empty' || scenario==='no-engine') assert.equal(row?.turns,0);
      if (scenario==='error' || scenario==='cancel') assert.equal(row?.turns,1);
      if (scenario==='no-turns') assert.equal(row,undefined);
      if (scenario==='restart' || truncated) {await tick();assert.equal(calls,1);}
    });
  }
});

test('idle batching retains a committed native summary for retry without a second inference', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pet-batch-'))), repo = join(root, 'repo'); mkdirSync(repo);
  const host = createCore({dataDir:join(repo,'.chatpet/data/core'),companionId:'fish',scopeId:'owner',ownerActorId:'owner',displayName:'Fish',character:'Fixture'});
  const unwrap = <T>(r: {ok:true;value:T}|{ok:false;error:unknown}) => { if(!r.ok) throw Error(JSON.stringify(r.error)); return r.value; };
  const prefs = unwrap(await host.services.preferences.read(host.operator.request('prefs'),{}));
  const saved = unwrap(await host.services.preferences.save(host.operator.request('bind'),{expectedRevision:prefs.revision,workspace:{id:'repo',path:repo,title:'Repo'},conversation:prefs.conversation}));
  unwrap(await host.services.workspace.initialize(host.operator.request('init'),{expectedPreferencesRevision:saved.revision}));
  const previous = host.workspace.companionConfiguration();
  unwrap(await host.services.workspace.saveCompanion(host.operator.request('settings'),{workspaceId:'repo',expectedSettings:previous,
    settings:{...previous,memorySummaryTurns:10,memorySummaryIdleMinutes:1,memorySummaryMinimumMinutes:0}}));
  let event!: (session: unknown, event: unknown) => void, dispose!: () => Promise<void>;
  let inferences = 0, writes = 0;
  const log: object[] = [];
  const session = {id:'session',header:{cwd:repo,agentPreset:companionPresets.face.id},snapshotEvents:()=>log};
  const engine = {async compactNow() {
    const compactionId = 'tx-' + ++inferences, summarySeq = 42 + log.length;
    const summary = [{type:'text',text:'The unfinished plan remains pending.'}];
    log.push({type:'compaction/start',seq:summarySeq-1,time:Date.now(),data:{compactionId}},
      {type:'compaction/summary',seq:summarySeq,time:Date.now(),data:{compactionId,summary}},
      {type:'user/message',seq:summarySeq+1,time:Date.now(),data:{source:{kind:'compact-checkpoint',compactionId}},
        surfaceOp:{op:'replace',startSeq:15,endSeq:25},sourceEventSeqs:[summarySeq-1,summarySeq]},
      {type:'compaction/end',seq:summarySeq+2,time:Date.now(),data:{compactionId}});
    return {summarySeq,summary};
  }};
  const agent = {session,status:'idle'};
  const ctx = {get(name:string) {
    if(name==='workspaceRegistry') return {get:()=>({path:repo,sessionIds:['session']})};
    if(name==='agentPresets') return {serviceFor:()=>engine};
  }, agents:{get:()=>agent}, on(_name:string,fn:typeof event) {event=fn;},effect(fn:()=>typeof dispose) {dispose=fn();},logger:()=>({warn(){}})};
  host.native.resolveNativeScope=()=>({workspaceId:'repo',path:repo,storageId:host.workspace.storageId(),guest:false});
  const memory=new NativeMemory(host.workspace.runtime,{dataDir:join(repo,'.chatpet/data/memory'),python:'/unused/python'});
  memory.connection.start=async()=>{};
  memory.connection.validate=async()=>'eligible';
  memory.connection.call=async<T>()=>{
    if(++writes===1) throw Error('Temporary provider outage');
    return {id:'summary-42'} as T;
  };
  host.native.memory=memory;
  try {
    t.mock.timers.enable({apis:['Date','setInterval'],now:1_800_000_000_000});
    host.workspace.runtime.store.put('native-session-sources','session',['owner-source']);
    host.workspace.runtime.store.put('memory-source-work','owner-source',{workspaceId:host.workspace.storageId(),state:'acknowledged'});
    host.workspace.runtime.store.put('memory-ack','owner-source',{sourceId:'owner-source',observationId:'already-observed'});
    installMemoryBatch(ctx as unknown as Context,host);
    event(session,{type:'turn/end',time:Date.now(),data:{turn:1,reason:{kind:'completed'}}});
    t.mock.timers.tick(59_000); await new Promise(resolve=>setImmediate(resolve));
    assert.equal(inferences,0);
    t.mock.timers.tick(1000); await new Promise(resolve=>setImmediate(resolve));
    assert.equal(inferences,1); assert.equal(writes,1);
    const pending = host.workspace.runtime.store.get<{summary:{seq:number};turns:number;error:string}>('memory-batch','session')!;
    assert.equal(pending.summary.seq,42); assert.equal(pending.turns,1); assert.match(pending.error,/outage/);
    t.mock.timers.tick(59_000); await new Promise(resolve=>setImmediate(resolve)); assert.equal(writes,1);
    t.mock.timers.tick(1000); await new Promise(resolve=>setImmediate(resolve));
    assert.equal(inferences,1,'Retry must reuse the successful native summary'); assert.equal(writes,2);
    assert.equal(host.workspace.runtime.store.get<{turns:number}>('memory-batch','session')!.turns,0);
    // A retained native checkpoint can include a period when Memory was off.
    // It must still compact locally without backfilling that period into Bank.
    host.workspace.runtime.store.put('native-session-sources','session',['owner-source','off-source']);
    event(session,{type:'turn/end',time:Date.now(),data:{turn:2,reason:{kind:'completed'}}});
    t.mock.timers.tick(60_000);await new Promise(resolve=>setImmediate(resolve));
    assert.equal(inferences,2,'Native idle compaction still runs');
    assert.equal(writes,2,'Mixed Memory-off checkpoint is not sent to Bank');
    const withheld=host.workspace.runtime.store.get<{turns:number;summary?:unknown;lastSummary:{state:string;reason:string}}>('memory-batch','session')!;
    assert.equal(withheld.turns,0);assert.equal(withheld.summary,undefined);
    assert.deepEqual({state:withheld.lastSummary.state,reason:withheld.lastSummary.reason},{state:'withheld',reason:'memory_off_sources_not_observed'});
    t.mock.timers.tick(300_000);await new Promise(resolve=>setImmediate(resolve));
    assert.equal(writes,2,'The withheld checkpoint is not retried forever');
  } finally { await dispose?.(); t.mock.timers.reset(); await host.close(); rmSync(root,{recursive:true,force:true}); }
});


test('后台按原生事务恢复摘要、逐次核对凭证，只向预设引擎申请新摘要', async t => {
  const root = mkdtempSync(join(tmpdir(), 'compaction-recovery-'));
  let store = new CoreStore(root);
  const clock = 1_800_000_000_000;
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now: clock});
  const content = '同样的正文\n第二行';
  const parts = content.split('\n').map(text => ({type: 'text', text}));
  const work = {workspaceId: 'repo', path: root, turns: 1, lastActivity: clock, lastAttempt: 0};
  type LogEvent = {seq: number; type: string; data: object; time: number; surfaceOp?: object; sourceEventSeqs?: number[]};
  const logs = new Map<string, LogEvent[]>();
  const saved = new Map<string, {summary_seq: number; content: string; template?: string}>();
  const generated: string[] = [];
  const sources = ['source'];
  function create(id: string) {
    logs.set(id, []);
    store.put('native-session-sources', id, sources);
    store.put('memory-batch', id, {...work, sessionId: id});
  }
  function transaction(id: string, tx: string, change = '') {
    const events = logs.get(id)!;
    const append = (type: string, data: object, extra: Partial<LogEvent> = {}) => {
      const seq = events.length;
      events.push({type, seq, data, time: clock, ...extra});
      return seq;
    };
    const start = append('compaction/start', {compactionId: tx});
    const seq = append('compaction/summary', {compactionId: tx, summary: parts});
    if (change !== 'no-replace') {
      append('user/message', {source: {kind: 'compact-checkpoint', compactionId: change === 'wrong-replace' ? 'another' : tx}},
        {surfaceOp: {op: 'replace', startSeq: 0, endSeq: 0}, sourceEventSeqs: [start, seq]});
    }
    if (change !== 'no-end') {
      append('compaction/end', {compactionId: change === 'wrong-end' ? 'another' : tx,
        ...(change === 'failed' ? {error: 'fixture commit failure'} : {})});
    }
    return seq;
  }
  function receipt(id: string, tx: string, text = content) {
    store.put('companion-compaction-template', digest([id, tx]), {template: 'companion-1', contentDigest: digest(text)});
  }
  for (const id of ['old-pending', 'new-pending', 'manual', 'crash', 'same-after-downgrade', 'different-text']) {
    create(id);
    if (id === 'same-after-downgrade') {
      transaction(id, 'before');
      receipt(id, 'before');
    }
    const seq = transaction(id, 'selected');
    if (id !== 'old-pending' && id !== 'same-after-downgrade') receipt(id, 'selected', id === 'different-text' ? '另一正文' : content);
    if (id.endsWith('pending')) store.put('memory-batch', id,
      {...work, sessionId: id, lastActivity: clock + 1, lastSummary: {seq, state: 'joined', reason: null, at: clock},
        summary: {seq, content, sources, turns: 1}});
  }
  create('withheld-pending');
  const withheldSeq = transaction('withheld-pending', 'old');
  store.put('memory-batch', 'withheld-pending', {...work, sessionId: 'withheld-pending', turns: 2,
    summary: {seq: withheldSeq, content, sources: ['unobserved-source'], turns: 1}});
  const broken = ['no-replace', 'wrong-replace', 'wrong-end', 'failed', 'no-end'];
  const invalidStored = ['stored-no-replace', 'stored-failed', 'stored-content', 'stored-no-engine'];
  for (const id of [...broken, ...invalidStored]) {
    create(id);
    const state = id.startsWith('stored-') ? id.slice(7) : id;
    const seq = transaction(id, 'partial', state === 'no-engine' ? 'no-replace' : state);
    receipt(id, 'partial');
    if (id.startsWith('stored-')) store.put('memory-batch', id, {...work, sessionId: id,
      summary: {seq, content: state === 'content' ? '不一致的待办' : content, sources, turns: 1}});
  }
  const needsRetry = [...broken, ...invalidStored.filter(id => id !== 'stored-no-engine')];
  create('guest');
  store.put('memory-batch', 'guest', {...work, sessionId: 'guest', retryAt: clock + 900_000, failures: 3});
  store.put('memory-source-work', 'source', {workspaceId: 'bank'});
  // 模拟宿主事务已经结束、Core 尚未写待办就退出，重启时恢复持久存储及原生日志。
  store.close();
  store = new CoreStore(root);
  const sessions = new Map([...logs].map(([id, events]) => [id, {id, snapshotEvents: () => events}]));
  const memory = {
    prepare: async () => ({storageId: 'bank'}), assertBinding() {}, capture: async () => {},
    connection: {validate: async () => 'eligible', call: async (_: string, args: {session_id: string; summary_seq: number; content: string; template?: string}) => {
      saved.set(args.session_id, args);
      return {id: 'memory-' + args.session_id};
    }},
  };
  const host = {native: {memoryFor: () => memory, nativeScopeFor: () => ({workspaceId: 'repo', path: root}),
      registerReviewCompaction: () => ({revoke: async () => {}}), companionPorts: new CompanionPorts()},
    workspace: {runtime: {store}, status: () => ({state: 'ready', target: {id: 'repo', path: root}}),
      sessionStatus: () => ({state: 'ready', target: {id: 'repo'}}), companionConfiguration: () => ({memorySummaryTurns: 1})}};
  let observed!: (session: unknown, event: unknown) => void;
  let globalLookups = 0;
  const ctx = {agents: {get: (id: string) => ({session: sessions.get(id), status: 'idle'})},
    get(name: string) {
      if (name === 'compaction') {globalLookups++; return {compactNow() {throw Error('误用全局引擎');}};}
      if (name === 'agentPresets') return {serviceFor: ({session}: {session: {id: string}}) => {
        const {id} = session;
        if (!needsRetry.includes(id)) return undefined;
        return {compactNow: async () => {
          generated.push(id);
          const seq = transaction(id, 'retry');
          receipt(id, 'retry');
          return {summarySeq: seq, summary: parts};
        }};
      }};
    },
    on(_: string, listener: typeof observed) {observed = listener;}, effect() {}, logger: () => ({warn() {}})};
  const stop = installMemoryBatch(ctx as unknown as Context, host as unknown as ReturnType<typeof createCore>);
  try {
    const turn = {type: 'turn/end', time: clock, data: {reason: {kind: 'completed'}}};
    observed(sessions.get('guest'), turn);
    assert.equal(store.require<{turns:number}>('memory-batch','guest').turns, 1, '无引擎不会积累新的 guest 轮次');
    t.mock.timers.tick(1000);
    await new Promise<void>(done => setImmediate(done));
    assert.equal(store.require<{turns: number}>('memory-batch', 'withheld-pending').turns, 1,
      '收回一份旧待办只能消费它当时记录的轮数');
    assert.equal(saved.size, 6 + needsRetry.length);
    assert.deepEqual(generated.sort(), needsRetry.sort());
    for (const id of ['old-pending', 'same-after-downgrade', 'different-text']) assert.equal('template' in saved.get(id)!, false, id);
    for (const id of ['new-pending', 'manual', 'crash', ...needsRetry]) assert.equal(saved.get(id)?.template, 'companion-1', id);
    for (const id of needsRetry) assert.equal(saved.get(id)?.summary_seq, logs.get(id)!.length - 3, '只提交重试后完整的事务');
    assert.equal(saved.get('same-after-downgrade')?.summary_seq, 5, '同正文的旧凭证属于前一笔事务');
    const cleared = store.require<{turns:number; error:string; failures:number}>('memory-batch', 'guest');
    const invalid = store.require<{summary?:unknown; turns:number; error:string}>('memory-batch', 'stored-no-engine');
    assert.equal(invalid.summary, undefined);
    assert.equal(invalid.turns, 0);
    assert.equal(invalid.error, 'no_compaction_service');
    assert.equal(cleared.turns, 0);
    assert.equal(cleared.error, 'no_compaction_service');
    assert.equal(cleared.failures, 0);
    observed(sessions.get('guest'), turn);
    t.mock.timers.tick(1000);
    assert.deepEqual(store.require('memory-batch', 'guest'), cleared);
    assert.equal(globalLookups, 0);
  } finally {
    await stop();
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('当面材料在回执中断后续写，且只按精确原生替换扣轮一次', async t => {
  const root = mkdtempSync(join(tmpdir(), 'compaction-material-'));
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now: 1_800_000_000_000});
  const sessionId = 'face', summary = [{type: 'text', text: '我记得合成素材。'}];
  const sources = [{id: 'fixture-source', revision: '1'}];
  const binding = {workspaceId: 'repo', path: root, storageId: 'bank'};
  type LogEvent = {seq: number; type: string; time: number; data: object;
    surfaceOp?: 'append' | {op: 'replace'; startSeq: number; endSeq: number}; sourceEventSeqs?: number[]};
  const log: LogEvent[] = [], nodes: number[] = [];
  const append = (type: string, data: object, extra: Partial<LogEvent> = {}) => {
    const seq = log.length;
    log.push({type, seq, time: Date.now(), data, ...extra});
    if (extra.surfaceOp === 'append') nodes.push(seq);
    if (extra.surfaceOp && typeof extra.surfaceOp === 'object') {
      const start = nodes.indexOf(extra.surfaceOp.startSeq), end = nodes.indexOf(extra.surfaceOp.endSeq);
      assert.ok(start >= 0 && end >= start);
      nodes.splice(start, end - start + 1, seq);
    }
    return seq;
  };
  append('system/message', {role: 'system', content: [{type: 'text', text: '合成身份'}]}, {surfaceOp: 'append'});
  for (let turn = 1; turn <= 8; turn++) {
    append('turn/start', {turn});
    append('user/message', {role: 'user', content: [{type: 'text', text: '合成输入 ' + turn}]}, {surfaceOp: 'append'});
    append('assistant/message', {role: 'assistant', content: [{type: 'text', text: '合成回答 ' + turn}]}, {surfaceOp: 'append'});
    append('turn/end', {turn, reason: {kind: 'completed'}});
  }
  const oldNodes = [...nodes];
  const agent = {
    id: sessionId, status: 'idle', ctx: {},
    session: {id: sessionId, surface: {nodes}, snapshotEvents: () => log, eventAt: (seq: number) => log[seq],
      deriveEventMessage: (event: LogEvent) => event.data, requestHeader: () => undefined},
    runMaintenance: async <T>(job: (signal: AbortSignal) => Promise<T>) => job(new AbortController().signal),
  } as unknown as Agent;
  let inferences = 0, flushes = 0, bootId = 0;
  let releaseReceipt: (() => void) | undefined;
  const engine = {prepareMaterial: async () => {
    inferences++;
    return {summary, sources, provider: 'fixture', model: 'fixture'};
  }};
  const providerEntries = new Map<string, {id: string}>();
  const writes: {material_id: string; session_id: string; content: string; sources: typeof sources; template: string}[] = [];
  const memory = {
    prepare: async () => binding, assertBinding() {},
    connection: {call: async (operation: string, args: typeof writes[number]) => {
      assert.equal(operation, 'summary');
      writes.push(args);
      let entry = providerEntries.get(args.material_id);
      if (!entry) {
        entry = {id: 'memory-' + args.material_id};
        providerEntries.set(args.material_id, entry);
      }
      if (writes.length === 1) await new Promise<void>(resolve => {releaseReceipt = resolve;});
      return entry;
    }},
  };
  let store = new CoreStore(root), ports: CompanionPorts, stop = async () => {};
  function boot() {
    ports = new CompanionPorts();
    const home = {...binding, bootId: 'fixture-' + ++bootId, generation: 0};
    const host = {native: {memoryFor: () => memory, nativeScopeFor: () => ({...binding, guest: false}),
        registerReviewCompaction: () => ({revoke: async () => {}}), companionPorts: ports},
      workspace: {runtime: {store}, status: () => ({state: 'ready', target: {id: binding.workspaceId, path: root}}),
        homeScope: () => home, companionConfiguration: () => ({memorySummaryTurns: 8, memorySummaryMinimumMinutes: 0})}};
    const ctx = {
      agents: {get: () => agent}, sessions: {flush: async () => {flushes++; return true;}},
      get: () => ({serviceFor: () => engine, composedPreset: () => companionPresets.face.id}),
      on() {}, effect() {}, logger: () => ({warn() {}}),
    };
    stop = installMemoryBatch(ctx as unknown as Context, host as unknown as ReturnType<typeof createCore>);
  }
  async function restart() {
    const stopped = stop();
    releaseReceipt?.();
    await stopped;
    store.close();
    store = new CoreStore(root);
    boot();
  }
  async function tick() {
    t.mock.timers.tick(1000);
    await new Promise<void>(done => setImmediate(done));
  }
  const material = () => store.require<{id: string; state: string; compactionId?: string; memoryId?: string}>('companion-compaction-material', sessionId);
  const batch = () => store.require<{turns: number; lastActivity: number; lastSummary?: {seq: number}}>('memory-batch', sessionId);
  const ready = () => ports.get('readyCompactionMaterial')!(agent);
  function started(id: string, compactionId: string) {
    ports.get('reportCompactionLanding')!(agent, id, compactionId);
  }
  function transaction(compactionId: string, seqs: readonly number[], replace: boolean) {
    const start = append('compaction/start', {compactionId});
    const span = {start: seqs[0], end: seqs.at(-1)!};
    const seq = append('compaction/summary', {compactionId, summary, shadowedSeqs: seqs, shadowedRange: span});
    if (replace) append('user/message', {source: {kind: 'compact-checkpoint', compactionId}}, {
      surfaceOp: {op: 'replace', startSeq: span.start, endSeq: span.end}, sourceEventSeqs: [start, seq, ...seqs],
    });
    return seq;
  }

  try {
    store.put('memory-batch', sessionId,
      {sessionId, workspaceId: 'repo', path: root, turns: 8, lastActivity: Date.now(), lastAttempt: 0});
    boot();
    await tick();
    assert.equal(material().state, 'pending');
    assert.equal(material().memoryId, undefined);
    assert.equal(batch().turns, 8);
    assert.equal(providerEntries.size, 1);
    assert.deepEqual(nodes, oldNodes, '落盘回执之前会话不变');
    const id = material().id;

    await restart();
    await tick();
    assert.equal(inferences, 1, '重启续写已生成的材料');
    assert.deepEqual(writes, Array(2).fill({material_id: id, session_id: sessionId, content: summary[0].text, sources, template: 'companion-1'}));
    assert.equal(providerEntries.size, 1);
    assert.equal(material().state, 'ready');
    assert.equal(material().memoryId, providerEntries.get(id)!.id);
    const span = ready()!.span.seqs;
    assert.deepEqual(span, oldNodes.slice(1, 9), '选中前四轮并保留系统头和最后四轮');

    started(id, '未写日志');
    await restart();
    assert.equal(ready()?.id, id);
    assert.equal(material().compactionId, undefined);
    assert.equal(batch().turns, 8);

    started(id, '只写摘要');
    const partialSeq = transaction('只写摘要', span, false);
    await restart();
    assert.equal(ready()?.id, id);
    assert.equal(store.get('native-summary-memory', digest([sessionId, partialSeq])), undefined);
    assert.equal(batch().turns, 8);
    append('compaction/end', {compactionId: '只写摘要', error: 'fixture interrupted'});

    started(id, '回执对应的事务');
    const otherSeq = transaction('正文相同的另一事务', oldNodes.slice(9, 11), true);
    append('compaction/end', {compactionId: '正文相同的另一事务'});
    await restart();
    assert.equal(ready()?.id, id, '同正文的另一替换不能消费这份材料');
    assert.equal(store.get('native-summary-memory', digest([sessionId, otherSeq])), undefined);
    assert.equal(batch().turns, 8);

    started(id, '实际落下');
    const landedSeq = transaction('实际落下', span, true);
    store.put('memory-batch', sessionId, {...batch(), sessionId, workspaceId: 'repo', path: root,
      turns: 9, lastActivity: Date.now() + 1, lastAttempt: 0});
    await restart();
    assert.equal(ready(), undefined, '已替换的材料不再申请落下');
    await tick();
    assert.equal(material().state, 'landed');
    assert.equal(batch().turns, 5, '只扣覆盖的四轮，保留新完成的轮次');
    assert.equal(batch().lastSummary?.seq, landedSeq);
    assert.equal(store.get('native-summary-memory', digest([sessionId, landedSeq])), providerEntries.get(id)!.id);
    assert.equal(flushes, 1);

    await restart();
    await tick();
    assert.equal(batch().turns, 5);
    assert.equal(flushes, 1);
    assert.equal(inferences, 1);
    assert.equal(writes.length, 2);
  } finally {
    const stopped = stop();
    releaseReceipt?.();
    await stopped;
    store.close();
    rmSync(root, {recursive: true, force: true});
  }
});

async function idleFace(t: TestContext, life = false, shadowedTokens = 100) {
  const root = mkdtempSync(join(tmpdir(), 'compaction-idle-face-'));
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now: 1_800_000_000_000});
  const session = Session.create(SessionId('idle-face')), store = new CoreStore(root), ctx = new Context();
  const selection = {provider: 'fixture', model: 'chat'};
  const binding = {workspaceId: 'repo', path: root, storageId: 'bank', bootId: 'fixture', generation: 1};
  const target = {id: binding.workspaceId, path: root};
  const ready = () => ({state: 'ready', target});
  const connection = new MemoryConnection({dataDir: root, python: '/unused/python'});
  connection.call = async <T>(operation: string, args: Record<string, unknown>) => {
    if (operation === 'summary') return {id: args.material_id ? 'material-memory' : 'checkpoint-memory'} as T;
    assert.equal(operation, 'validate');
    const items = args.items as ValidationItem[] | undefined;
    return (items ? {decisions: Object.fromEntries(items.map(({key}) => [key, 'eligible']))} : {decision: 'eligible'}) as T;
  };
  const memory = {connection, prepare: async () => binding, assertBinding() {}};
  let requestReview!: (id: string, day?: string) => void;
  const host = {native: {memoryFor: () => memory, nativeScopeFor: () => ({...binding, guest: false}),
      registerReviewCompaction: (request: typeof requestReview) => {requestReview = request; return {revoke: async () => {}};},
      companionPorts: new CompanionPorts()},
    workspace: {runtime: {store}, status: ready, sessionStatus: ready, homeScope: () => binding,
      readCompanionHome: () => ({sessionId: session.id}),
      companionConfiguration: () => ({memorySummaryTurns: null, memorySummaryIdleMinutes: 1, memorySummaryMinimumMinutes: 0})}};
  const agent = {id: session.id, session, status: 'idle', ctx, options: selection,
    runMaintenance: async <T>(job: (signal: AbortSignal) => Promise<T>) => job(new AbortController().signal)} as unknown as Agent;
  let modelCalls = 0, stop = async () => {};
  t.after(async () => {await stop(); await ctx.fiber.dispose(); store.close(); rmSync(root, {recursive: true, force: true});});
  await ctx.plugin(scope => {
    scope.provide('petCore', host);
    scope.provide('petWorld', {sessionStatus: ready});
    scope.provide('sessions', {flush: async () => true});
    scope.provide('tokenMeter', {
      measure: () => ({nodes: session.surface.nodes.map(seq => ({seq, tokens: shadowedTokens, heuristicTokens: shadowedTokens}))}),
      estimateMessage: () => 10,
    });
    scope.provide('llm', {async *stream() {
      modelCalls++;
      yield {type: 'block-start', index: 0, blockType: 'text'};
      yield {type: 'block-end', index: 0, block: {type: 'text', text: '我记得合成记录。'}};
      yield {type: 'finish', reason: {kind: 'stop'}};
    }});
  });
  await ctx.plugin(CompanionCompactionEngine, {auto: false});
  const engine = ctx.get('compaction') as CompanionCompactionEngine;
  type TurnEnd = ReturnType<typeof session.append<'turn/end'>>;
  let observe!: (session: Session, event: TurnEnd) => void;
  const batchContext = {agents: {get: () => agent}, sessions: ctx.get('sessions'),
    get: (key: string) => key === 'agentPresets'
      ? {serviceFor: () => engine, composedPreset: () => life ? companionPresets.life.id : companionPresets.face.id} : undefined,
    on(_: string, listener: typeof observe) {observe = listener;}, effect() {}, logger: () => ({warn() {}})};
  if (life) host.native.companionPorts.register('isRunningLifeHome', id => id === session.id);
  stop = installMemoryBatch(batchContext as unknown as Context, host as unknown as ReturnType<typeof createCore>);

  function completeTurn(turn: number) {
    session.append('turn/start', {turn});
    const step = 1;
    if (turn === 1) session.append('system/message', {turn, step, message: createSystemMessage('合成身份')}, {surfaceOp: 'append'});
    const message = createUserMessage({source: {kind: 'user'}, content: [{type: 'text', text: '合成输入 ' + turn}]});
    const input = session.append('user/message', message, {surfaceOp: 'append'});
    store.put('native-user-source', digest([session.id, message.id]), 'fixture-input-' + turn);
    session.append('step/start', {turn, step});
    const reply = session.append('assistant/message', {turn, step, stream: [], message: createAssistantMessage({
      source: selection, content: [{type: 'text', text: '合成回复 ' + turn}],
    })}, {surfaceOp: 'append'});
    session.append('step/end', {turn, step});
    observe(session, session.append('turn/end', {turn, reason: {kind: 'completed'}}));
    return [input.seq, reply.seq];
  }
  async function tick(ms = 1000) {
    t.mock.timers.tick(ms);
    await new Promise<void>(done => setImmediate(done));
  }
  const batch = () => store.require<{turns: number; lastSummary?: {seq: number}; retryAt?: number; failures?: number}>('memory-batch', session.id);
  const material = () => store.get<{state: string}>('companion-compaction-material', session.id);
  return {agent, batch, completeTurn, connection, engine, material, requestReview, modelCalls: () => modelCalls, session, store, tick};
}

test('当面第六轮手动压缩后，第十轮闲置接合并整理，保留最近四轮', async t => {
  const {agent, batch, completeTurn, engine, material, modelCalls, session, store, tick} = await idleFace(t);
  const firstSix = Array.from({length: 6}, (_, i) => completeTurn(i + 1)).flat();
  const signal = new AbortController().signal;
  const manual = await engine.compactNow(agent, signal);
  assert.ok(manual);
  assert.deepEqual(manual.shadowedSeqs, firstSix.slice(0, -1), '手动压缩留下第六轮回复');
  await tick();
  const recent = Array.from({length: 4}, (_, i) => completeTurn(i + 7)).flat();
  assert.equal(batch().turns, 10);
  await tick(60_000);
  assert.equal(batch().lastSummary?.seq, manual.summarySeq);
  assert.equal(store.get('native-summary-memory', digest([session.id, manual.summarySeq])), 'checkpoint-memory');
  assert.equal(batch().turns, 5, '接合只扣前五个完整轮次');
  await tick();
  assert.equal(material()?.state, 'ready');
  assert.equal(modelCalls(), 2);
  const beforeLanding = [...session.surface.nodes];
  assert.deepEqual(beforeLanding.slice(2), [firstSix.at(-1), ...recent]);
  session.append('turn/start', {turn: 11});
  const landed = await engine.compactIfNeeded(agent, 'pressure', signal);
  assert.deepEqual(landed?.shadowedSeqs, beforeLanding.slice(1, 3));
  assert.deepEqual(session.surface.nodes.slice(2), recent);
  assert.equal(modelCalls(), 2, '落下材料无需再次推理');
  await tick();
  assert.equal(material()?.state, 'landed');
  assert.equal(batch().turns, 4);
});

test('逐项校验返回 422 时，后台材料不落盘并保留轮数退避', async t => {
  const {batch, completeTurn, connection, material, modelCalls, tick} = await idleFace(t);
  const validate = t.mock.method(connection, 'call', async (_operation: string, _args: Record<string, unknown>, _bank?: string) => {
    throw Object.assign(Error('旧 provider 不支持 items'), {status: 422});
  });
  for (let turn = 1; turn <= 5; turn++) completeTurn(turn);
  await tick(60_000);
  assert.equal(validate.mock.callCount(), 1);
  const [operation, args, bank] = validate.mock.calls[0].arguments;
  assert.equal(operation, 'validate');
  assert.equal(bank, 'bank');
  assert.ok(Array.isArray(args.items) && args.items.length > 0);
  assert.equal(material(), undefined);
  assert.equal(modelCalls(), 0);
  assert.equal(batch().turns, 5);
  assert.equal(batch().failures, 1);
  assert.ok((batch().retryAt ?? 0) > Date.now());
});

for (const [id, day, tokens] of [['MA-A1','2026-11-15',100], ['MA-A2','2026-11-15',1], ['MA-A3',undefined,100]] as const) {
  test(id + ' 回顾整理使用原生压缩并结清一次', async t => {
    const {session, store, completeTurn, requestReview, modelCalls, batch, tick} = await idleFace(t, true, tokens);
    for (let turn = 1; turn <= 5; turn++) completeTurn(turn);
    requestReview(session.id, day);
    await tick();
    const summaries = session.snapshotEvents().filter(event => event.type === 'compaction/summary');
    assert.deepEqual(summaries.flatMap(event => event.data.summary), id === 'MA-A2' ? [] : [{type:'text',text:
      day ? day + ' 的回顾已经做完，之前的生活经过不再留在这里，那天的事和感受已经写进日记，想回看时可以用翻看工具找。'
        : '我记得合成记录。'}]);
    assert.equal(modelCalls(), day ? 0 : 1);
    assert.equal(store.get('review-compaction-request', session.id), undefined);
    if (day) assert.equal((batch().lastSummary as {reason?:string})?.reason, 'review_reset');
    await tick(2000);
    assert.equal(session.snapshotEvents().filter(event => event.type === 'compaction/start').length, 1);
  });
}
