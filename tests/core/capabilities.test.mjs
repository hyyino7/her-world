import vm from 'node:vm';
import ts from 'typescript';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {Context} from '@deepseek-ai/cordis';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import Tools from '@deepseek-ai/dsh-tools';
import {
  corePlugin, memoryPlugin, lifePlugin, desktopPlugin, roomPlugin, voicePlugin, emotionPlugin,
} from '../../dist/tests/behavior-list/entries.js';
import * as consolePlugin from '../../dist/src/console/plugin.js';
import {createCore} from '../../dist/src/core/index.js';
import {until, value} from '../behavior-list/fixture.mjs';
import {installSessionServices,installToolRoot} from '../../dist/tests/support/session.js';

const nativeUnavailable = ['unavailable', 'Native component is not available'];
const operations = {
  presentation: ['send', 'stop', 'fold', 'reopen'],
  body: ['open', 'close', 'drag', 'play'],
  life: ['start', 'stop', 'inspect', 'interact'],
};
const ready = ['ready', null];
const pausedLife = ['disabled', 'Life is paused', operations.life];
const stoppedMemory = ['degraded', 'Memory provider stopped; chat continues without recall on failure'];
const bankOperations = ['observe', 'recall', 'correct', 'withdraw', 'validate'];
const connectedMemory = ['ready', 'Shared Bank available for native observation and recall', bankOperations];
const disabledMemory = ['disabled', 'Memory is off for the next turn in every conversation; retained Bank and native logs remain'];
const closedDesktop = ['disabled', 'Desktop window is closed'];
const unboundDesktop = ['unavailable', 'Bind a workspace to open the desktop'];
const unavailableExpression = ['unavailable', 'Requires a bound workspace and expression assets'];
const recordsRow = ['memory.records', 'memory'];
const unavailableRecord = ['unavailable', null];
const rowOrder = [
  ['core.conversation', 'core'], ['memory.lifecycle', 'memory'], ['life.pursuits', 'life'],
  ['desktop.presentation', 'desktop'], ['desktop.body', 'desktop'], ['desktop.room', 'desktop'],
  ['voice.speech', 'voice'], ['console.operations', 'console'], ['emotion.expression', 'emotion'],
  recordsRow, ['memory.withdrawals', 'memory'],
];
function rows(order, statuses) {
  return order.flatMap(([id, owner]) => {
    if (statuses[id] === null) return [];
    const [state, reason, supportedOperations = []] = statuses[id] ?? nativeUnavailable;
    return [{id, owner, contractVersion: '0.3', state, reason, supportedOperations}];
  });
}

// 保留 ceb3529 的既有能力行，按 T3、T8、S5 核对新增的记忆库和记录状态。
function expected({bound, desktopOpen, hear, missing}) {
  const desktop = desktopOpen ? ready : bound ? closedDesktop : unboundDesktop;
  const all = {
    'core.conversation': bound
      ? ['ready', 'Native DSH owns ordinary conversation execution', ['native-chat']]
      : ['unavailable', 'Bind a workspace to use the companion'],
    'memory.lifecycle': bound ? connectedMemory : stoppedMemory,
    'memory.records': bound ? ['ready', null, ['read', 'write']] : unavailableRecord,
    'memory.withdrawals': bound ? ['ready', '撤回补做就绪'] : unavailableRecord,
    'life.pursuits': bound ? pausedLife : ['unavailable', 'Bind a workspace to start Life', operations.life],
    'desktop.presentation': [...desktop, operations.presentation],
    'desktop.body': [...desktop, operations.body],
    'desktop.room': bound ? ['ready', null, ['view', 'garden', 'history']] : ['unavailable', 'Bind a workspace to open the room'],
    'voice.speech': !bound ? ['unavailable', 'Bind a workspace to use speech']
      : hear ? ['ready', null, ['speak', 'hear']] : ['degraded', 'Speech recognition provider is unavailable', ['speak']],
    'emotion.expression': bound ? ['ready', null, ['express', 'recordPlayback']] : unavailableExpression,
  };
  const absent = {
    petMemory: {'memory.lifecycle': bound ? [...disabledMemory, bankOperations] : disabledMemory},
    petLife: {'life.pursuits': null},
    petDesktop: {'desktop.presentation': null, 'desktop.body': null},
    petRoom: {'desktop.room': null},
    voice: {'voice.speech': null},
    console: {'console.operations': null},
    petEmotion: {'emotion.expression': null},
  };
  return rows(rowOrder, {...all, ...absent[missing]});
}

function temporaryCore() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'capability-table-')));
  const repo = join(root, 'workspace');
  mkdirSync(repo);
  return {
    root, repo,
    cleanup: () => rmSync(root, {recursive: true, force: true}),
    config: {dataDir: join(root, 'core'), companionId: 'fixture', scopeId: 'fixture',
      ownerActorId: 'owner', displayName: 'Fixture', character: ''},
  };
}

test('独立 createCore 只返回当前由 Core 登记的能力', async t => {
  const temp = temporaryCore();
  const host = createCore(temp.config);
  t.after(async () => {try {await host.close();} finally {temp.cleanup();}});
  const actual = value(await host.services.core.listCapabilities(host.operator.request('capabilities'), {}));
  assert.deepEqual(actual, rows([...rowOrder.slice(0, 2), recordsRow], {'memory.records': unavailableRecord}));
});

async function pluginFixture(t) {
  const temp = temporaryCore();
  const root = new Context();
  const fibers = [];
  t.after(async () => {
    try {
      for (const fiber of fibers.reverse()) await fiber.dispose();
    } finally {
      temp.cleanup();
    }
  });
  const install = async (plugin, config) => {
    const fiber = await root.plugin(plugin, config);
    fibers.push(fiber);
    return fiber;
  };

  let desktopOpen = false, hear = false;
  const workspace = {id: 'world', path: temp.repo, title: 'Fixture', sessionIds: [], status: () => 'ok'};
  const routes = new Map();
  const peer = {principal: {kind: 'owner'}, signal: new AbortController().signal};
  await install({
    apply(ctx) {
      for (const service of ['agents', 'sessions', 'sessionPersistence', 'agentLoop', 'agentPresets',
        'sessionController', 'petBehavior']) ctx.provide(service, {});
      ctx.provide('profileContext', {dir: temp.root});
      ctx.provide('workspaceRegistry', {get: id => id === workspace.id ? workspace : undefined, list: () => [workspace]});
      ctx.provide('webServer', {getOrigin: () => 'http://fixture.invalid', register: () => () => {}});
      ctx.provide('petPlatform', {bodyStatus: () => ({running: desktopOpen})});
      ctx.provide('speechToText', {transcribe() {}, resolve() {}, listProviders: () => hear ? ['fixture'] : []});
      ctx.provide('connection', {browserPeer: peer, fetch: {register(route) {
        routes.set(route.path, route.fetch);
        return () => routes.delete(route.path);
      }}});
    },
  });
  await installSessionServices(root);
  await install(SystemPrompt, {includeHarnessIdentity: false});
  await install(Tools);
  await installToolRoot(root);
  await install(corePlugin, {...temp.config, memory: {
    python: resolve('.venv/bin/python'), dataDir: join(temp.repo, '.chatpet/data/memory'),
  }});
  const host = root.get('petCore');
  const plugins = {
    console: consolePlugin, petMemory: memoryPlugin, petLife: lifePlugin, petDesktop: desktopPlugin, petRoom: roomPlugin,
    voice: voicePlugin, petEmotion: emotionPlugin,
  };
  const loaded = new Map();
  const component = service => service === 'voice' ? host.native.voiceTable.lookup(root) : root.get(service);
  async function load(service) {
    loaded.set(service, await install(plugins[service]));
    const module = service === 'console' ? undefined : component(service);
    if (service !== 'console') assert.ok(module, service + ' 已加载');
    if (service === 'petEmotion') module.registerCatalog('fixture', {
      actions: [{name: 'wave', description: 'Fixture action'}], stickers: [],
    });
  }
  for (const service of Object.keys(plugins)) await load(service);
  let sequence = 0;
  const request = () => host.operator.request('capabilities-' + sequence++);
  return {
    modules: Object.keys(plugins), load,
    async unload(service) {
      const fiber = loaded.get(service);
      await fiber.dispose();
      fibers.splice(fibers.indexOf(fiber), 1);
      loaded.delete(service);
      if (service !== 'console') assert.equal(component(service), undefined, service + ' 已卸载');
    },
    async bind() {
      const {revision, conversation} = value(await host.services.preferences.read(request(), {}));
      const saved = value(await host.services.preferences.save(request(), {expectedRevision: revision, conversation,
        workspace: {id: workspace.id, path: workspace.path, title: workspace.title}}));
      assert.equal(value(await host.services.workspace.initialize(request(), {expectedPreferencesRevision: saved.revision})).state, 'ready');
    },
    async waitForBank() {
      assert.equal(await host.records.forWorkspace(workspace.id).awaitWriteReady(), true, '记录初始化完成');
      await until(() => host.native.memory.connection.eligibilityEpoch(), '撤回补做完成');
    },
    setPresentation(open, recognition) {desktopOpen = open; hear = recognition;},
    async list() {return value(await host.services.core.listCapabilities(request(), {}));},
    async sourcePolicies() {
      return host.native.sourceTable.policyRows();
    },
    async snapshot() {
      const method = 'chatpetSettings/snapshot', path = '/api/' + method;
      const response = await routes.get(path)(new Request('http://fixture.invalid' + path, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({type: 'client-request', method, rpcId: 'snapshot', payload: {requestId: 'snapshot', input: {}}}),
      }));
      return value((await response.json()).result);
    },
  };
}

test('全部模块加载后登记现有会话策略，且每个授权面引用有效的行为清单条目', async t => {
  const f = await pluginFixture(t);
  await f.bind();
  const policies = await f.sourcePolicies();
  assert.deepEqual(policies.map(policy => policy.row), [1, 2, 3, 4, 7, 8, 9]);
  const index = JSON.parse(readFileSync(new URL('../behavior-list/index.json', import.meta.url), 'utf8'));
  const behaviorIds = new Set(index.entries.map(entry => entry.id));
  for (const policy of policies) {
    const declarations = [policy.tools, policy.memoryObservation, policy.emotionUpdate?.footer, policy.emotionUpdate?.tool];
    for (const declaration of declarations) {
      assert.ok(declaration?.description.trim(), `第 ${policy.row} 行缺少授权说明`);
      assert.ok(Array.isArray(declaration.behaviorIds), `第 ${policy.row} 行缺少行为清单引用`);
      for (const id of declaration.behaviorIds) assert.ok(behaviorIds.has(id), `第 ${policy.row} 行引用了未知条目 ${id}`);
    }
  }
});

test('能力输出逐行匹配已登记的状态，覆盖单模块卸载和恢复', async t => {
  const f = await pluginFixture(t);
  for (const bound of [false, true]) {
    if (bound) {
      await f.bind();
      await f.waitForBank();
    }
    async function compare(missing, phase) {
      for (const desktopOpen of [false, true]) for (const hear of [false, true]) {
        f.setPresentation(desktopOpen, hear);
        const scenario = {bound, desktopOpen, hear, missing};
        assert.deepEqual(await f.list(), expected(scenario), JSON.stringify({phase, ...scenario}));
      }
    }
    await compare(undefined, '全部加载');
    for (const service of f.modules) {
      await f.unload(service);
      await compare(service, '缺席');
      await f.load(service);
      await compare(undefined, '恢复 ' + service);
    }
  }
});

function descendants(node) {
  if (!node?.children) return [];
  return node.children.flatMap(child => [child, ...descendants(child)]);
}

function renderStatus(path, snapshot) {
  let entry, page, props, cursor;
  const state = [], effects = [];
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({type, props, children}),
    useState(initial) {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], next => {state[index] = typeof next === 'function' ? next(state[index]) : next;}];
    },
    useRef: current => ({current}),
    useId: () => 'fixture',
    useEffect(fn) {effects.push(fn);},
  };
  runInNewContext(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    window: {__ModuleLoader__: {load: info => {entry = info;}}},
    AbortController, crypto, setTimeout, clearTimeout,
  });
  entry.factory(() => React).apply({
    connection: {rpc: {call: async () => ({ok: true, value: snapshot})}},
    slots: {
      inject(name, register) {if (name === 'settings.section') register();},
      register(slot, component) {page = component; props = slot.inject();},
    },
  });
  const render = () => {cursor = 0; return descendants(page(props));};
  return {render, effects};
}

test('设置页缺席状态、哔哩哔哩和 Memory 使用各自的显示规则', async t => {
  const f = await pluginFixture(t);
  const stopped = await f.snapshot();
  await f.bind();
  await f.waitForBank();
  const connected = await f.snapshot();
  for (const [snapshot, coreLabel, providerLabel, statusLines] of [
    [stopped, '不可用', '未运行，按需启动', []],
    [connected, '可用', '已连接', ['记忆库进程就绪', '撤回补做就绪']],
  ]) {
    const capabilities = snapshot.capabilities.filter(({owner}) => !['emotion', 'desktop', 'life', 'voice'].includes(owner));
    for (const path of ['../../src/console/client.js', '../../src/desktop/platform/client.js']) {
      const {render, effects} = renderStatus(path, {...snapshot, capabilities});
      const initial = render();
      assert.ok(!initial.some(node => node?.props?.role === 'tab' && node.children[0] === '连接'));
      assert.ok(!initial.some(node => node?.type === 'button' && node.children.includes('连接聊天渠道')));
      // 通过实际的页面挂载、快照请求和工作区标签打开运行状态。
      const cleanup = effects.map(effect => effect()).filter(Boolean);
      t.after(() => cleanup.forEach(dispose => dispose()));
      initial.find(node => node?.props?.role === 'tab' && node.children[0] === '工作区').props.onClick();
      await new Promise(resolve => setImmediate(resolve));
      const detail = render().find(node => node?.type === 'details' && node.children[0].children[0] === '运行状态');
      assert.ok(detail, path);
      const terms = descendants(detail).filter(node => ['dt', 'dd'].includes(node?.type));
      const labels = terms.flatMap(node => descendants(node).filter(child => typeof child === 'string'));
      assert.deepEqual(labels, [
        '核心服务', coreLabel, '记忆', providerLabel, ...statusLines, '情绪', '不可用', '桌宠', '不可用', '生活', '不可用',
        '哔哩哔哩', '未报告', '语音', '不可用', 'World 基础组件', '已加载 ' + snapshot.worldModules.length + ' 项',
      ], path);
      assert.deepEqual(descendants(terms[3]).filter(node => node?.props?.role === 'status').map(node => node.children[0]), statusLines, path);
    }
  }
});

const source=readFileSync(new URL('../../src/console/client.js',import.meta.url),'utf8');
const parsed=ts.createSourceFile('client.js',source,ts.ScriptTarget.Latest,true);
let roleBlock,settingsPage;function visit(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='SettingsPage')settingsPage=node;if(ts.isIfStatement(node)&&node.expression.getText(parsed)==="active === 'role'")roleBlock=node.getText(parsed);ts.forEachChild(node,visit);}visit(parsed);assert.ok(roleBlock);assert.ok(settingsPage);
const saveMethod=settingsPage.body.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='save').getText(parsed);
const clone=value=>JSON.parse(JSON.stringify(value));
for(const bound of [true,false])test(`R6-01: actual role/profile view forwards its captured ${bound?'bound':'explicitly unbound'} editor scope`,async()=>{
  const actions=[],calls=[],expectedScope={preferencesRevision:7,workspaceId:bound?'A':null,storageId:bound?'bank-A':null};
  const context=vm.createContext({
    active:'role',prefix:'test',ready:bound,boundId:bound?'A':null,workspaceId:bound?'A':null,identityDirty:true,profileDirty:true,
    snapshot:{editorScope:expectedScope,identity:{revision:3,displayName:'A'},profile:{revision:4}},draft:{identity:{displayName:'New A',character:'New role'},profile:'New user'},
    h:(type,props,...children)=>({type,props,children}),Card:'Card',React:{Fragment:'Fragment'},world:new Set(),document:{},
    fields:(...values)=>values,field:()=>null,editIdentity:()=>()=>{},editDocument:()=>()=>{},setDraft:()=>{},sourceAbsent:()=>null,
    FoundationEditor:'FoundationEditor',CompanionArchive:'CompanionArchive',request:()=>{throw Error('Unexpected child request');},
    saveButton:(operation,enabled,action)=>{actions.push({operation,enabled,action});return null;},
    save:async(operation,input)=>{calls.push({operation,input});},
  });
  vm.runInContext('(function(){'+roleBlock+'})()',context);
  await actions.find(item=>item.operation==='identity').action();
  assert.deepEqual(calls[0].input.expectedScope,expectedScope);assert.equal(calls[0].input.displayName,'New A');
  if(bound){await actions.find(item=>item.operation==='profile').action();assert.deepEqual(calls[1].input.expectedScope,expectedScope);assert.equal(calls[1].input.text,'New user');}
  else assert.equal(actions.find(item=>item.operation==='profile').enabled,false);
});
for(const switched of [false,true])test(`R6-01: conversation-settings acknowledgement ${switched?'cannot retag another workspace':'advances its own editor scope while retaining role drafts'}`,async()=>{
  const workspace={id:switched?'B':'A',path:switched?'/fixture/B':'/fixture/A'},editorScope={preferencesRevision:7,workspaceId:workspace.id,storageId:'bank-'+workspace.id};
  let snapshot={editorScope,preferences:{revision:7,workspace},identity:{revision:3,displayName:'Original',character:'Original'}},draft={identity:{displayName:'unsaved-role',character:'unsaved-role'},profile:'unsaved-profile'};
  const before=clone(snapshot),originalDraft=clone(draft),context=vm.createContext({
    busy:null,lifetime:{current:new AbortController()},stopDesktopWait(){throw Error('Unexpected desktop path');},
    request:async()=>({revision:8,workspace:{id:'A',path:'/fixture/A'},conversation:{maxSteps:3}}),
    setBusy(){},setError(){},setNotice(){},setSnapshot:update=>{snapshot=update(snapshot);},setDraft:update=>{draft=update(draft);},
  });
  vm.runInContext(saveMethod,context);
  await context.save('preferences',{expectedRevision:7,workspaceId:'A'},'conversation');
  if(switched)assert.deepEqual(snapshot,before);
  else{assert.equal(snapshot.preferences.revision,8);assert.equal(snapshot.editorScope.preferencesRevision,8);assert.equal(snapshot.editorScope.storageId,'bank-A');}
  assert.deepEqual(draft,originalDraft);
});
