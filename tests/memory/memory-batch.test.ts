import test from 'node:test';
import assert from 'node:assert/strict';
import {companionPresets} from '../../src/core/companion-presets.js';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { CoreStore, digest } from '../../src/core/storage.js';
import { createCore } from '../../src/core/index.js';
import { installMemoryBatch } from '../../src/memory/batch.js';
import { NativeMemory } from '../../src/core/native/memory.js';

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
      registerReviewCompaction: () => ({revoke: async () => {}}), companionPorts: new Map()},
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
