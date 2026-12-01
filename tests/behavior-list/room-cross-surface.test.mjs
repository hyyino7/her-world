import assert from 'node:assert/strict';
import {linkSync,readFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {panelNodes} from './economy-panel.mjs';
import {fixture,signal,until} from './fixture.mjs';

// 通过公开设置槽加载整个 Console 客户端，RPC 请求转到已挂载的插件。
function consoleSettings(t, host) {
  let factory, slot, component, refresh;
  const h = (type, props, ...children) => ({type, props:props ?? {}, children});
  runInNewContext(readFileSync(new URL('../../src/console/client.js',import.meta.url),'utf8'), {
    window:{__ModuleLoader__:{load(module) {factory = module.factory;}}},
    AbortController, crypto, setTimeout, clearTimeout,
    setInterval(callback) {refresh = callback;},
    clearInterval() {refresh = undefined;},
  });
  function hook(initialize) {
    const index = component.cursor++;
    component.hooks[index] ??= initialize();
    return component.hooks[index];
  }
  const react = {
    createElement:h,
    Fragment:'fragment',
    useState(initial) {
      const state = hook(() => ({value:typeof initial === 'function' ? initial() : initial}));
      return [state.value, next => {state.value = typeof next === 'function' ? next(state.value) : next;}];
    },
    useRef(initial) {return hook(() => ({current:initial}));},
    useId() {return 'fixture-settings';},
    useEffect(effect) {
      hook(() => {component.effects.push(effect); return true;});
    },
  };
  factory(() => react).apply({
    slots:{
      inject(_name, register) {register();},
      register(route, render) {
        if (route.name === 'settings.section' && route.id === 'her-world') slot = {route, render};
      },
    },
    connection:{rpc:{call(prefix, method, {input,requestId}) {
      assert.equal(prefix,'/api');
      assert.match(method,/^chatpetSettings\//);
      return host.settings(method.slice('chatpetSettings/'.length),input,requestId);
    }}},
  });
  assert.ok(slot,'Console 已登记设置页面');
  function mount(render, props) {
    const instance = {cursor:0,hooks:[],effects:[]};
    return () => {
      component = instance;
      instance.cursor = 0;
      const tree = render(props);
      for (const effect of instance.effects.splice(0)) {
        const stop = effect();
        if (stop) t.after(stop);
      }
      return tree;
    };
  }
  async function openTab(label, select) {
    const renderSettings = mount(slot.render,slot.route.inject());
    const [tab] = panelNodes(renderSettings(), node => node.props.role === 'tab' && node.children[0] === label);
    assert.ok(tab,`Console 有${label}标签页`);
    tab.props.onClick();
    let panel;
    await until(() => {
      [panel] = panelNodes(renderSettings(), select);
      return panel;
    },`Console 读取设置后显示${label}页`);
    return panel;
  }
  return {
    async openLife(workspaceId) {
      const life = await openTab('生活', node => typeof node.type === 'function'
        && node.props.workspaceId === workspaceId && typeof node.props.request === 'function');
      const renderLife = mount(life.type,life.props);
      const currentLocation = () => {
        const [row] = panelNodes(renderLife(), node => node.children[0]?.type === 'dt'
          && node.children[0].children[0] === '现在');
        return row?.children[1]?.children[0];
      };
      await until(currentLocation,'Console 显示生活页的当前位置');
      return {currentLocation,refresh:() => refresh()};
    },
    async prepareSwap(workspaceId) {
      const {type,props} = await openTab('工作区', node => node.type?.name === 'PrepareSwap');
      assert.equal(props.workspaceId,workspaceId);
      const render = mount(type,props);
      const button = label => panelNodes(render(), node => node.type === 'button' && node.children[0] === label)[0];
      return async function check(label='准备换包') {
        await button(label).props.onClick();
        const lines = panelNodes(render(),node => node.props.role === 'status' || node.type === 'li');
        return {text:lines.map(node=>node.children[0]),retry:Boolean(button('再试一次'))};
      };
    },
    async selfVersionNote(workspaceId) {
      const {type,props} = await openTab('角色', node => node.props.endpoint === 'self');
      const base = await props.request('self',{workspaceId});
      assert.equal(base.mode,'file');
      const tree = mount(type,{...props,value:{base,text:base.text}})();
      const [note] = panelNodes(tree, node => node.type === 'p' && node.props.className === 'cp-muted');
      return note?.children[0];
    },
  };
}

test('Room 计划执行、地点中文标签、Console 显示与 Desktop 公开投影一致', async t => {
  const f = await fixture(t,{console:true,room:true,platform:true,economy:false});
  const workspaceId = 'world';
  f.registry.list = () => [f.workspace];
  f.workspace.status = async () => 'ok';
  const room = () => f.service('petRoom').request(workspaceId,'roomState',{},'location-read',signal());
  const platform = f.service('petPlatform');
  const {path} = platform.ownerAccess(workspaceId);
  const desktopRequest = endpoint => platform.handle(
    new URL(`http://fixture.invalid${path}/${endpoint}`),'GET',undefined,signal());
  async function desktopLocation() {
    assert.equal((await desktopRequest('config-live')).status,200);
    const {status,obj} = await desktopRequest('state');
    assert.equal(status,200);
    return obj.sections['nativeBody/behavior'].data.her;
  }
  const readLabels = async () => {
    const active = await f.begin('owner-b');
    try {return await f.tool(active,'room_state',{view:'overview'});}
    finally {await f.end(active);}
  };
  const location = ({room,spot,roomName,spotLabel}) => [room,spot,roomName,spotLabel];
  const console = await consoleSettings(t,f).openLife(workspaceId);
  const before = (await room()).her;
  assert.deepEqual(location(await desktopLocation()),location(before));
  assert.equal(console.currentLocation(),`${before.roomName} · ${before.spotLabel}，${before.activity}`);

  const operation = {operationId:'cross-surface-move',kind:'move',activity:'去厨房的水槽前',room:'kitchen',spot:'sink'};
  const invalid = {...operation,operationId:'cross-surface-wrong-room',room:'living'};
  await assert.rejects(f.body.startPlanned(workspaceId,invalid),{message:'计划中的房间位置不存在'});
  assert.equal(await f.body.inspectPlanned(workspaceId,invalid.operationId),undefined);
  assert.deepEqual(location((await room()).her),location(before));

  const started = await f.body.startPlanned(workspaceId,operation);
  assert.equal(started.phase,'moving');
  const {her:walking} = await room();
  assert.ok(walking.walking && walking.etaMs > 0);
  t.mock.timers.tick(Math.ceil(walking.etaMs));
  const receipt = await f.body.inspectPlanned(workspaceId,operation.operationId);
  assert.equal(receipt?.operationId,operation.operationId);
  assert.equal(receipt.status,'completed');

  const arrived = (await room()).her;
  assert.deepEqual(location(arrived),['kitchen','sink','厨房','水槽前']);
  assert.equal(arrived.walking,false);
  const queried = await readLabels();
  assert.equal(queried.layout.rooms.find(({id}) => id === operation.room)?.name,arrived.roomName);
  assert.equal(queried.layout.spots[operation.room][operation.spot].label,arrived.spotLabel);
  assert.deepEqual(location(queried.her),location(arrived));
  assert.deepEqual(location(await desktopLocation()),location(arrived));
  await console.refresh();
  assert.equal(console.currentLocation(),`${arrived.roomName} · ${arrived.spotLabel}，${arrived.activity}`);
});

test('Console 我是谁区分等待迁移和未配置记忆库', async t => {
  for (const memory of [true,false]) await t.test(memory ? '等重启迁移' : '未配置', async t => {
    const f = await fixture(t,{console:true,economy:false,life:false,memory,policy:true,configure(services) {
      services.set('appReady',{onReady(listener){listener();return ()=>{};}});
    }});
    f.registry.list = () => [f.workspace];
    f.workspace.status = async () => 'ok';
    assert.equal(await consoleSettings(t,f).selfVersionNote('world'),memory
      ? '重启 DSH、迁入记忆库后才开始保留旧版本。'
      : '没有配置记忆库时不保留旧版本。');
  });
});

test('TS-32 Console 准备换包显示五种定稿结果与重试入口', async t => {
  for (const memory of [false,true]) await t.test(memory?'记忆库':'文件', async t => {
    const f=await fixture(t,{console:true,policy:true,life:false,economy:false,memory});
    f.registry.list=()=>[f.workspace];
    f.workspace.status=async ()=>'ok';
    const records=f.host.records.forWorkspace('world');
    assert.ok(await records.awaitWriteReady());
    const check=await consoleSettings(t,f).prepareSwap('world');
    if (!memory) {
      assert.deepEqual(await check(),{text:['这个工作区的日记和自述就是文件本身，随时可以换包。'],retry:false});
      return;
    }
    const key={record:'diary',key:'2026-11-15'};
    assert.equal((await records.write({...key,bytes:Buffer.from('合成日记'),source:'reupgrade',
      expected:'0',requestId:'console-swap-test'})).exported,true);
    assert.deepEqual(await check(),{text:['可以换包：日记和自述的导出都是最新的（共 1 份）。'],retry:false});
    const file=records.file(key);
    linkSync(file,file+'.linked');
    try {
      assert.deepEqual(await check(),{text:['还不能换包：1 份日记或自述的导出没有跟上。',
        'diary/2026-11-15.md · 不是普通文件，没有处理。'],retry:true});
    } finally {unlinkSync(file+'.linked');}
    assert.equal((await check('再试一次')).retry,false);
    const db=new DatabaseSync(join(f.config.memory.dataDir,'data/memory.db'));
    try {
      db.exec("UPDATE pet_record_migration SET phase='imported'");
      assert.deepEqual(await check(),{text:['日记和自述正在迁入记忆库，迁完之前不要换包。'],retry:false});
      db.exec("UPDATE pet_record_migration SET phase='unknown'");
      assert.deepEqual(await check(),{text:['还不能换包：记忆库的状态读不出来（无法识别迁移阶段）。'],retry:true});
    } finally {
      db.exec("UPDATE pet_record_migration SET phase='switched'");
      db.close();
    }
  });
});
