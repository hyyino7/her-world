'use strict';

const {app, BrowserWindow, ipcMain, nativeImage, protocol, session} = require('electron');
const assert = require('node:assert/strict');
const {mock} = require('node:test');
const {closeSync, mkdtempSync, mkdirSync, openSync, rmSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join, resolve} = require('node:path');
const {performance} = require('node:perf_hooks');
const {setTimeout: delay} = require('node:timers/promises');

const scheme = 'room-stage0';
const origin = scheme + '://fixture';
const clockStart = Date.parse('2026-11-15T12:00:00+07:00');
const shotMonotonicMs = 1000;
const shotFacing = 0;
const viewport = {width:1280,height:900};
const shotQuality = 'balanced';

async function until(label, read, timeout = 10000, diagnose) {
  const deadline = performance.now() + timeout;
  const expired = Symbol();
  const watchdog = new AbortController();
  const poll = async () => {
    while (performance.now() < deadline) {
      const result = await read();
      if (result) return result;
      await delay(30);
    }
    return expired;
  };
  try {
    const result = await Promise.race([poll(),delay(timeout,expired,{signal:watchdog.signal})]);
    if (result !== expired) return result;
  } finally {
    watchdog.abort();
  }
  const details = diagnose ? '\n' + JSON.stringify(await diagnose()) : '';
  throw Error('等待超时：' + label + details);
}

const preload = resolve(__dirname,'../../src/room/window-preload.cjs');

const browserFixture = `(() => {
  let offset = 0, source, selections = 0;
  const sources = [];
  const api = window.__roomFixture = {
    jumpWall: ms => { offset += ms; },
    select: name => { source = name; },
    selectionCount: () => selections,
    tracks: () => sources.map(track => track.readyState)
  };
  if (FIXED_TIME !== null) Date.now = () => FIXED_TIME + offset;
  // Screenshot poses may read the monotonic clock even with a fixed animation step.
  if (new URLSearchParams(location.search).get('shot') === '1') performance.now = () => ${shotMonotonicMs};
  if (!navigator.mediaDevices) return;
  // Only return streams of the patterns made here. Never ask for a real screen.
  navigator.mediaDevices.getDisplayMedia = async () => {
    selections++;
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    try {
      if (!canvas.captureStream || !source || !ctx) throw Error('no synthetic source');
      const colors = source === 'A' ? ['#ff0011','#00ff30'] : ['#0044ff','#ffdd00'];
      let frame = 0;
      const draw = () => {
        ctx.fillStyle = colors[frame++ % colors.length];
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      };
      draw();
      const stream = canvas.captureStream(20);
      const [track] = stream.getVideoTracks();
      if (!track) throw Error('no synthetic video track');
      sources.push(track);
      const timer = setInterval(() => {
        if (track.readyState === 'ended') clearInterval(timer);
        else draw();
      }, 220);
      addEventListener('pagehide', () => { clearInterval(timer); track.stop(); }, {once:true});
      return stream;
    } catch (error) {
      api.sourceError = String(error.message);
      throw error;
    }
  };
})();`;

// Observe the real draw call. A fixed camera is used only when sampling pixels.
const observeDraw = `
window.__roomFixture.quality = tier;
window.__roomFixture.draws = 0;
window.__roomFixture.presentation = () => ({nativeVisible,presentationReady,presentationNeedsSnapshot,
  requestInFlight,applied:companionAppliedVersion,expected:companionExpectedVersion,tvCastPending});
const drawRoom = renderer.render.bind(renderer);
renderer.render = (scene,camera) => {
  if (renderer.getRenderTarget() !== null) return drawRoom(scene,camera);
  const probe = window.__roomFixture;
  let view = camera;
  if (probe.fixedView) {
    view = camera.clone();
    view.position.fromArray(probe.fixedView.position);
    view.lookAt(...probe.fixedView.target);
    if (probe.fixedView.cutaway) world.updateCutaway(view.position,new THREE.Vector3(...probe.fixedView.cutaway));
  }
  const start = performance.now();
  drawRoom(scene,view);
  probe.firstDrawAt ??= performance.timeOrigin + start;
  probe.draws++;
  probe.onDraw?.({at:start,elapsed:performance.now()-start,position:camera.position.toArray()});
  if (probe.sampleFrame) {
    probe.sampleFrame = false;
    probe.frame = renderer.domElement.toDataURL('image/png');
  }
  if (SHOT && probe.draws === 2) {
    // The second Room shot draw precedes HOME_READY. Read the WebGL canvas
    // in this draw call, while its drawing buffer still holds this frame.
    const gl = renderer.getContext();
    const layer = actor.layers[actor.active];
    const poster = !layer.material.map?.isVideoTexture && layer.material.map?.image;
    const spriteReady = actor.group.visible && layer.mesh.visible && layer.material.opacity === 1
      && layer.video.paused && poster?.complete && poster.naturalWidth > 0;
    probe.shot = {
      data: renderer.domElement.toDataURL('image/png'),
      inputs: {
        viewport: [innerWidth,innerHeight,gl.drawingBufferWidth,gl.drawingBufferHeight,devicePixelRatio,renderer.getPixelRatio()],
        tier, contextLost: gl.isContextLost(),
        clock: [state?.now,Date.now(),performance.now()],
        environment: [state?.hour,state?.env?.lamp,state?.her?.asleep,state?.her?.kind],
        position: state?.her?.pos, facing: state?.her?.facing,
        camera: [view.matrixWorld.toArray(),view.projectionMatrix.toArray()],
        appearance: spriteReady ? 'webm' : null, poster: poster?.src ?? null, clip: actor.current,
        sprite: {visible:layer.mesh.visible,opacity:layer.material.opacity,
          paused:layer.video.paused,seeking:layer.video.seeking,time:layer.video.currentTime,ready:layer.video.readyState},
        pose: actor.group.matrixWorld.toArray(), phase: actor._time
      }
    };
  }
};`;

function instrumentRoom(source) {
  const replace = (before,after) => {
    assert.equal(source.split(before).length,2,'找不到唯一的 Room 测试注入点：'+before);
    source = source.replace(before,() => after);
  };
  const renderSetup = '\nrenderer.setSize(innerWidth, innerHeight, false);';
  replace(renderSetup,renderSetup + observeDraw);
  // Placing the actor preserves her previous heading, which the shot camera follows.
  const applyState = 'function applyState(next) {';
  replace(applyState,applyState + `
  if (SHOT && next?.her) next = {...next, her:{...next.her, facing:${shotFacing}}};`);
  // The shot boot prepares its own sprite and pose. Keep live clip loading
  // from changing the active layer and fading the shot poster asynchronously.
  replace('function syncCharacter() {','function syncCharacter() {\n  if (SHOT) return;');
  const prepareSprite = 'if (!ok) await actor.prepareShot(n, 2.4);\n      actor.setVisible(true);';
  replace(prepareSprite,prepareSprite + `
      const layer = actor.layers[actor.active];
      layer.fade = 1;
      layer.setTarget(1);`);
  return source;
}

// Call before Electron is ready. The default clock runs in real time for C.
async function createRoomWindow({now = null, width = viewport.width, height = viewport.height} = {}) {
  const temporary = mkdtempSync(join(tmpdir(),'room-stage0-window-'));
  app.setPath('userData', temporary);
  app.setPath('sessionData', temporary);
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  protocol.registerSchemesAsPrivileged([{scheme, privileges:{standard:true, secure:true, supportFetchAPI:true, stream:true}}]);

  const cleanup = [];
  const pending = new Map();
  const rendererGone = Promise.withResolvers();
  rendererGone.promise.catch(() => {});
  let win, isolated, hold, fixture, visibilityRevision = 0;
  let rendererFailure;
  const visibility = () => ({visible:!!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized(),
    revision:visibilityRevision});
  const close = async () => {
    hold?.release.resolve();
    for (const abort of pending.values()) abort.abort();
    if (win && !win.isDestroyed()) win.destroy();
    ipcMain.removeHandler('chatpet-room:request');
    ipcMain.removeHandler('chatpet-room:visibility');
    ipcMain.removeListener('chatpet-room:cancel', cancel);
    if (isolated) await isolated.protocol.unhandle(scheme);
    for (const dispose of cleanup.reverse()) await dispose();
  };
  const cancel = (event, id) => {
    if (event.sender === win?.webContents) pending.get(id)?.abort();
  };
  app.once('quit', () => rmSync(temporary,{recursive:true,force:true}));

  try {
    const [{fixture: mount}, {roomAsset}] = await Promise.all([
      import('../behavior-list/fixture.mjs'), import('../../dist/src/room/assets.js')
    ]);
    fixture = await mount({after: fn => cleanup.push(fn), mock: now === null ? {timers:{enable(){}}} : mock}, {
      ...(now === null ? {} : {now:new Date(now).toISOString()}), policy:true, room:true, life:false, economy:false
    });
    if (now !== null) cleanup.unshift(() => mock.timers.reset());
    await app.whenReady();
    isolated = session.fromPartition(scheme);
    isolated.setPermissionRequestHandler((_contents,_permission,done) => done(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.setDisplayMediaRequestHandler((_request, done) => done({}));
    isolated.webRequest.onBeforeRequest(({url},done) => done({
      cancel: ![origin + '/', 'blob:' + origin + '/', 'data:'].some(prefix => url.startsWith(prefix))
    }));
    await isolated.protocol.handle(scheme,async request => {
      const path = new URL(request.url).pathname;
      const response = await roomAsset(request);
      if (!response.ok) return response;
      if (path === '/chatpet-room/index.html') {
        const script = browserFixture.replaceAll('FIXED_TIME',JSON.stringify(now));
        return new Response((await response.text()).replace('<head>',`<head><script>${script}</script>`),
          {headers:{'content-type':'text/html; charset=utf-8'}});
      }
      if (path === '/chatpet-room/app.js') {
        return new Response(instrumentRoom(await response.text()),
          {headers:{'content-type':'text/javascript; charset=utf-8'}});
      }
      return response;
    });

    const createdAt = performance.timeOrigin + performance.now();
    win = new BrowserWindow({width,height,useContentSize:true,enableLargerThanScreen:true,show:false,webPreferences:{
      session:isolated,preload,sandbox:true,contextIsolation:true,nodeIntegration:false,
      backgroundThrottling:false,spellcheck:false
    }});
    win.webContents.setAudioMuted(true);
    win.webContents.setWindowOpenHandler(() => ({action:'deny'}));
    win.webContents.on('will-navigate', event => event.preventDefault());
    const errors = [];
    const recordError = error => {
      errors.push(String(error).slice(0,500));
      if (errors.length > 8) errors.shift();
    };
    win.webContents.on('console-message', (_event,details,message) => {
      if (details.level === 'error' || details === 3) recordError(details.message ?? message);
    });
    win.webContents.once('render-process-gone', (_event,details) => {
      rendererFailure = Error(`Room 渲染进程退出：${details.reason}（${details.exitCode}）`);
      recordError(rendererFailure.message);
      rendererGone.reject(rendererFailure);
    });
    const publishVisibility = () => {
      visibilityRevision++;
      win.webContents.send('chatpet-room:visibility',visibility());
    };
    for (const event of ['show','hide','minimize','restore']) win.on(event,publishVisibility);
    ipcMain.handle('chatpet-room:visibility', event => {
      assert.equal(event.sender,win.webContents);
      return visibility();
    });
    const run = script => win.webContents.executeJavaScript(script);
    const debug = () => run('window.__homeDebug?.() ?? null');
    const actions = [];
    let lastState;
    let pendingOpinion;
    const diagnose = async () => ({window:visibility(), lastRevision:lastState?.behavior,
      requests:pending.size, actions:actions.slice(-5).map(row => row.input.action),
      page:await Promise.race([run(`(() => {
        const view = window.__homeDebug?.(), probe = window.__roomFixture;
        const element = id => document.getElementById(id);
        return {hidden:document.hidden, title:document.title, draws:probe?.draws,
          view:view && {statePos:view.statePos,displayPos:view.displayPos,walking:view.walking,
            spot:view.spot,loading:view.loading,charMode:view.charMode},
          presentation:probe?.presentation?.(), bridge:element('qqText')?.textContent,
          tv:{casting:view?.tvCasting,barHidden:element('tvBar')?.hidden,
            overlay:element('tvOverlay')?.getAttribute('aria-hidden'),
            videoReady:element('tvOverlayVideo')?.readyState, selections:probe?.selectionCount(),
            tracks:probe?.tracks(), sourceError:probe?.sourceError}};
      })()`).catch(error => ({error:error.message})), delay(750,{error:'读取页面状态超时'},{ref:false})]),
      recentErrors:errors.slice()});
    const waitFor = (label, read, timeout) => until(label,read,timeout,diagnose);
    const request = async (endpoint, data, id, signal) => {
      const task = fixture.service('petRoom').request('world',endpoint,data,id,signal);
      if (endpoint === 'roomTelevision') pendingOpinion = {task,signal};
      const result = await task;
      if (endpoint === 'roomState') {
        lastState = result;
        if (hold) {
          const capture = hold;
          hold = undefined;
          capture.captured.resolve(result);
          await capture.release.promise;
        }
      }
      if (endpoint === 'roomAction') actions.push({input:data,result});
      return result;
    };
    ipcMain.handle('chatpet-room:request', async (event,endpoint,data,id) => {
      assert.equal(event.sender,win.webContents);
      const abort = new AbortController();
      pending.set(id,abort);
      try { return await request(endpoint,data,id,abort.signal); }
      catch (error) {
        if (!abort.signal.aborted) recordError(endpoint+': '+error.message);
        throw error;
      }
      finally { pending.delete(id); }
    });
    ipcMain.on('chatpet-room:cancel',cancel);
    win.showInactive();
    const notify = behavior => win.webContents.send('chatpet-room:changed',{...behavior,workspaceId:'world',reason:'world'});
    return {
      win,run,debug,fixture,actions,close,notify,createdAt,until:waitFor,
      rendererGone:rendererGone.promise,
      get rendererFailure() { return rendererFailure; },
      drawCount: () => run('window.__roomFixture.draws'),
      async syncWindowVisibility(visible) {
        const state = visible ? '显示' : '隐藏';
        await waitFor('原生窗口已'+state, () => visibility().visible === visible);
        // Electron can change the native state without emitting show/hide.
        publishVisibility();
        await waitFor('Room 页面确认窗口已'+state, () => run(
          `window.__roomFixture.presentation().nativeVisible === ${visible}`));
      },
      get lastState() { return lastState; },
      get opinion() { return pendingOpinion; },
      action: (action, input = {}) => fixture.body.roomAction('world',{action,...input},'主人'),
      state: () => fixture.body.roomState('world'),
      advance: time => mock.timers.setTime(time),
      holdSnapshot() {
        const capture = {captured:Promise.withResolvers(),release:Promise.withResolvers()};
        hold = capture;
        return {captured:capture.captured.promise, release() {
          if (hold === capture) hold = undefined;
          capture.release.resolve();
        }};
      },
      async load({query = {}} = {}) {
        const params = new URLSearchParams({q:'balanced',clickmove:'1',sound:'0',...query});
        await win.loadURL(origin+'/chatpet-room/index.html?'+params);
        await waitFor('Room 场景加载', async () => {
          const view = await debug();
          return view?.statePos && view.loading.includes('hide');
        },25000);
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = {createRoomWindow,until};

const click = (room, id) => room.run(`document.getElementById(${JSON.stringify(id)}).click()`);
const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
const pointer = (room, type, point) => room.run(`document.getElementById('scene').dispatchEvent(
  new PointerEvent(${JSON.stringify(type)},{pointerId:1,button:0,bubbles:true,clientX:${point.x},clientY:${point.y}}))`);
const floorScreen = (room, x,z) => room.run(`(async () => {
  const THREE = await import('./vendor/three.module.js');
  const {camera,cameraQuat} = window.__homeDebug();
  const view = new THREE.PerspectiveCamera(40,innerWidth/innerHeight,.08,120);
  view.position.fromArray(camera);
  view.quaternion.fromArray(cameraQuat).normalize();
  view.updateMatrixWorld(true);
  const p = new THREE.Vector3(${x},.12,${z}).project(view);
  return {x:(p.x+1)*innerWidth/2,y:(1-p.y)*innerHeight/2};
})()`);

async function movement(room) {
  await room.load();
  await room.until('Room 已绘制初始快照',room.drawCount);
  const initial = await room.debug();
  assert.equal(initial.clickMoveOn,true);
  const state = await room.state();
  const held = room.holdSnapshot();
  let go;
  try {
    room.notify(state.behavior);
    const stale = await room.until('保留旧快照回包', () => Promise.race([held.captured,delay(25)]));
    assert.equal(stale.her.walking,false);

    const goal = [6.35,1.55];
    const target = await floorScreen(room,...goal);
    await pointer(room,'pointerdown',target);
    await pointer(room,'pointerup',target);
    go = await room.until('点击地面开始走路', () => room.actions.find(row => row.input.action === 'go'));
    assert.ok(go.result.changed);
    assert.ok(distance(go.input.pos,goal)<.2,'投射点击落在目标地面');
    await room.until('画面进入走路状态',async () => (await room.debug()).walking);
    await room.run(`(() => {
      const probe = window.__roomFixture;
      probe.walkFrames = [];
      probe.onDraw = () => probe.walkFrames.push(window.__homeDebug().walking);
    })()`);
    room.notify(go.result.behavior);
    await room.until('走路修订通知抵达窗口', () => room.run(
      `window.__roomFixture.presentation().expected?.revision === ${go.result.behavior.revision}`));
    held.release();
    await room.until('回收旧回包后重新读取', async () => room.lastState?.behavior.revision > stale.behavior.revision &&
      await room.run('!window.__roomFixture.presentation().requestInFlight'));
    const draws = await room.drawCount();
    await room.until('回收旧回包后继续绘制',async () => (await room.drawCount()) > draws);
    const frames = await room.run('window.__roomFixture.walkFrames');
    assert.ok(frames.length && frames.every(Boolean),'迟到的静止快照没有画出来');
    await room.run('delete window.__roomFixture.onDraw');
  } finally {
    held.release();
  }

  const sample = () => room.run('({t:performance.now(),p:window.__homeDebug().displayPos,wall:Date.now()})');
  const walking = go.result.home.her;
  for (const jump of [3600000,-7200000]) {
    const before = await sample();
    await room.run(`window.__roomFixture.jumpWall(${jump})`);
    const next = await room.until('墙钟跳变后保持行走',async () => {
      const current = await sample();
      return distance(current.p,before.p) > .025 ? current : null;
    },600);
    assert.equal(next.wall-before.wall,jump);
    assert.ok(distance(next.p,before.p) <= (walking.speed || 1.05)*(next.t-before.t)/1000+.15,
      '显示位置的推进受单调时钟限制');
  }
  await room.run('window.__roomFixture.jumpWall(3600000)');

  room.advance(go.result.home.now + Math.ceil(walking.etaMs) + 1);
  const arrived = await room.state();
  assert.equal(arrived.her.walking,false);
  assert.ok(distance(arrived.her.pos,go.input.pos)<.02,'按到达时间停在点击落点');
  room.notify(arrived.behavior);
  await room.until('窗口画出到达位置',async () => distance((await room.debug()).displayPos,arrived.her.pos)<.02);

  await room.fixture.restart();
  await room.load();
  await room.until('重建后的 Room 已绘制',room.drawCount);
  assert.deepEqual((await room.debug()).statePos,arrived.her.pos,'重建 Room 后点击落点保留');
  // Grab at floor level so the drag does not inherit an offset from the sprite's body.
  const start = await floorScreen(room,...arrived.her.pos);
  await pointer(room,'pointerdown',start);
  await room.until('长按拾起角色',() => room.run("document.getElementById('scene').classList.contains('grabbing')"));
  const goal = [5.0,3.6];
  const landing = await floorScreen(room,...goal);
  await pointer(room,'pointermove',landing);
  await pointer(room,'pointerup',landing);
  const place = await room.until('拖拽落点写回',() => room.actions.find(row => row.input.action === 'place'));
  assert.ok(place.result.changed && place.input.free);
  assert.ok(distance(place.result.home.her.pos,arrived.her.pos)>.7,'角色确实放到了另一处');
  assert.equal(place.result.home.her.spot,'free');
  assert.ok(distance(place.result.home.her.pos,goal)<.2,'拖放写回坐标在指针目标附近');
  await room.load();
  await room.until('重载后的 Room 已绘制',room.drawCount);
  const reloaded = await room.debug();
  assert.deepEqual(reloaded.statePos,place.result.home.her.pos,'重载后拖拽落点保留');
  assert.ok(reloaded.displayPos && distance(reloaded.displayPos,reloaded.statePos)<.02,'重载后实际绘制在写回的拖放落点');
}

async function sampleFrame(room) {
  await room.run('window.__roomFixture.frame = null; window.__roomFixture.sampleFrame = true');
  return nativeImage.createFromDataURL(await room.until('Room 实际绘制出图',
    () => room.run('window.__roomFixture.frame')));
}

async function fixedView(room, position, target, cutaway) {
  await room.run(`window.__roomFixture.fixedView = ${JSON.stringify({position,target,cutaway})}`);
}

function centerBitmap(image,width,height) {
  const size = image.getSize();
  return image.crop({x:Math.floor((size.width-width)/2),y:Math.floor((size.height-height)/2),width,height}).toBitmap();
}

async function television(room) {
  await room.load();
  await room.until('Room 已绘制初始快照',room.drawCount);
  const capabilities = await room.run(`({secure:isSecureContext, mediaDevices:!!navigator.mediaDevices,
    canvasCapture:typeof HTMLCanvasElement.prototype.captureStream === 'function'})`);
  if (Object.values(capabilities).some(supported => !supported)) {
    return '未适用（Electron 缺少合成画面所需的能力：'+JSON.stringify(capabilities)+'）';
  }
  const cast = async source => {
    await room.run(`window.__roomFixture.select(${JSON.stringify(source)})`);
    await click(room,'tvChip');
    return room.until('选择合成画面 '+source, () => room.run(
      `!document.getElementById('tvBar').hidden && window.__homeDebug().tvCasting`));
  };
  const off = async count => {
    await room.until('投屏和面板关闭', () => room.run(`!window.__homeDebug().tvCasting &&
      document.getElementById('tvBar').hidden && document.getElementById('tvOverlay').getAttribute('aria-hidden')==='true'`));
    assert.deepEqual(await room.run('window.__roomFixture.tracks()'),Array(count).fill('ended'));
  };
  const center = async () => {
    const bitmap = centerBitmap(await sampleFrame(room),20,20);
    return [bitmap[2],bitmap[1],bitmap[0]];
  };
  const isA = ([r,g,b]) => b+35 < Math.max(r,g) && Math.min(r,g)+35 < Math.max(r,g);
  const isB = ([r,g,b]) => b > r+45 || Math.min(r,g) > b+50;
  const seeB = async label => {
    const colors = new Set();
    await room.until(label,async () => {
      const pixel = await center();
      if (isB(pixel)) colors.add(pixel[2] > pixel[0] ? 'blue' : 'yellow');
      return colors.size === 2;
    });
  };
  await fixedView(room,[6.3,1.2,2.1],[6.3,1.2,.3]);
  await cast('A');
  await room.until('画面 A 映射到 3D 电视',async () => {
    const pixel = await center();
    return isA(pixel) && pixel;
  });
  await click(room,'tvWatchBtn');
  await room.until('一起看面板显示视频',() => room.run(`document.getElementById('tvOverlay').getAttribute('aria-hidden') === 'false' &&
    document.getElementById('tvOverlayVideo').readyState >= 2 && !document.getElementById('tvOverlayVideo').paused`));
  await room.until('一起看动作写回',() => room.actions.some(row => row.input.action === 'command' && row.input.spot === 'tv'));
  await click(room,'tvFollowBtn');
  await room.until('跟随面板显示',() => room.run("document.getElementById('tvCompanion').getAttribute('aria-hidden')==='false'"));
  await click(room,'tvCompanionShotBtn');
  const opinion = await room.until('原生电视请求',() => room.opinion);
  const outcome = assert.rejects(opinion.task);
  const sent = await room.until('原生电视会话收到图像',() => {
    const message = room.fixture.sent.find(row => row.source.kind === 'chatpet-room-tv');
    const agent = room.fixture.agents().find(row => row.inbox.nextTurn.includes(message));
    return agent && {agent,message};
  });
  assert.ok(sent.message.content.some(part => part.type === 'image'));
  const active = await room.fixture.begin(sent.agent.id,sent.message);
  try {
    await click(room,'tvFollowBtn');
    await room.until('关跟随后向原生会话发出取消',() => opinion.signal.aborted &&
      room.fixture.cancellations.some(cancel => cancel.id === sent.agent.id));
  } finally {
    await room.fixture.end(active,'cancelled','合成模型已取消');
    await outcome;
  }
  assert.equal((await room.debug()).tvCasting,true);
  const playing = await center();
  await room.until('观后感取消后合成电视仍绘制不同帧',async () => {
    const pixel = await center();
    return isA(pixel) && isA(playing) && (pixel[0]>pixel[1]) !== (playing[0]>playing[1]);
  });
  await click(room,'tvStopBtn');
  await off(1);
  await room.until('停投后 3D 电视不再绘制画面 A',async () => !isA(await center()));
  assert.equal(await cast('B'),true);
  await seeB('换屏后 3D 电视绘制画面 B 的两种颜色');
  room.win.hide();
  let hiddenDraws;
  try {
    await room.syncWindowVisibility(false);
    await off(2);
    hiddenDraws = await room.drawCount();
  } finally {
    room.win.show();
  }
  await room.syncWindowVisibility(true);
  await room.until('显示窗口后用新快照继续绘制',async () => (await room.drawCount()) > hiddenDraws);
  assert.equal((await room.debug()).tvCasting,false);
  assert.equal(await room.run('window.__roomFixture.selectionCount()'),2);
  assert.equal(await cast('B'),true);
  assert.equal(await room.run('window.__roomFixture.selectionCount()'),3,'恢复播放必须重新选择');
  await seeB('重选后 3D 电视恢复绘制画面 B 的两种颜色');
  await click(room,'tvStopBtn');
  await off(3);
}

async function memoryBoard(room) {
  await room.load();
  await room.until('Room 已绘制初始快照',room.drawCount);
  // The board shares the wall's thickness. Use the Room cutaway for its fixed view.
  await fixedView(room,[10.31,1.45,3.85],[8.41,1.45,3.85],[8.39,1.45,3.85]);
  const board = async () => centerBitmap(await sampleFrame(room),360,280);
  const before = await board();
  assert.ok((await board()).equals(before),'未写留言时固定镜头下记忆板像素可重拍');
  const leaveNote = async (text, count) => {
    await room.action('talk',{text});
    room.notify((await room.state()).behavior);
    await room.until('窗口已显示合成留言',() => room.run(`(() => {
      const notes = document.getElementById('visitorNotes').children;
      return notes.length === ${count} && notes[notes.length-1].textContent === ${JSON.stringify(text)};
    })()`));
  };
  const note = '海边的蓝色灯塔';
  await leaveNote(note,1);
  const after = await board();
  assert.ok(!after.equals(before),'固定镜头下的 3D 记忆板随留言改变');
  assert.ok((await board()).equals(after),'同一条留言的 3D 记忆板可以重拍');

  // world.js maps the 512×384 texture to a 0.8×0.6 plane. Center on the second
  // card's first line (344,76), so the crop stays inside the opaque paper.
  const cardY = 1.45 + (192-76)/640;
  const cardZ = 3.85 + (256-344)/640;
  await fixedView(room,[10.31,cardY,cardZ],[8.41,cardY,cardZ],[8.39,cardY,cardZ]);
  const cardText = async () => centerBitmap(await sampleFrame(room),110,36);
  await leaveNote(note,2);
  const originalText = await cardText();
  assert.ok((await cardText()).equals(originalText),'同一张卡片的文字区域可以重拍');
  await leaveNote('山顶的红色风车',3);
  assert.ok(!(await cardText()).equals(originalText),'保持两张卡片时，第二张卡片的绘制文字随等长留言改变');
}

function pixelDifference(before,after,width) {
  let pixels = 0, maxChannelDelta = 0;
  let minX = width, minY = before.length / 4 / width, maxX = -1, maxY = -1;
  for (let byte = 0; byte < before.length; byte += 4) {
    const delta = Math.max(
      Math.abs(before[byte]-after[byte]), Math.abs(before[byte+1]-after[byte+1]),
      Math.abs(before[byte+2]-after[byte+2]), Math.abs(before[byte+3]-after[byte+3]));
    if (!delta) continue;
    const x = (byte/4) % width;
    const y = Math.floor(byte/4/width);
    pixels++;
    maxChannelDelta = Math.max(maxChannelDelta,delta);
    minX = Math.min(minX,x); minY = Math.min(minY,y);
    maxX = Math.max(maxX,x); maxY = Math.max(maxY,y);
  }
  return {pixels,ratio:pixels/(before.length/4),maxChannelDelta,
    bounds:pixels ? {x:minX,y:minY,width:maxX-minX+1,height:maxY-minY+1} : null};
}

async function spriteAppearance(room) {
  const output = process.env.ROOM_STAGE0_SCREENSHOT_DIR;
  const position = [6.0,2.4];
  room.advance(clockStart);
  const placed = await room.action('place',{pos:position,free:true});
  assert.ok(placed.changed);
  const {width,height} = viewport;
  console.log('外观截图环境',JSON.stringify({electron:process.versions.electron,width,height,quality:shotQuality,output}));
  const shots = [];
  for (let run = 0; run < 2; run++) {
    await room.load({query:{shot:'1',shotView:'overview',focus:'1',hud:'0',q:shotQuality,char:'webm'}});
    const {data,inputs} = await room.until('Room 立绘出图完成',
      () => room.run("document.title === 'HOME_READY' && window.__roomFixture.shot"));
    const image = nativeImage.createFromDataURL(data);
    assert.ok(!image.isEmpty(),'截图包含场景');
    shots.push({image,inputs,size:image.getSize(),bitmap:image.toBitmap()});
  }
  const [first,second] = shots;
  assert.deepEqual(second.size,first.size,'两张立绘截图尺寸一致');
  const pixelsMatch = first.bitmap.equals(second.bitmap);
  if (!pixelsMatch) {
    console.error('截图差异 webm',JSON.stringify(pixelDifference(first.bitmap,second.bitmap,first.size.width)));
  }
  for (const {inputs,size} of shots) {
    const [cssWidth,cssHeight,bufferWidth,bufferHeight,,pixelRatio] = inputs.viewport;
    assert.deepEqual([cssWidth,cssHeight],[width,height],'截图 CSS 视口尺寸固定');
    const expectedSize = {width:Math.round(width*pixelRatio),height:Math.round(height*pixelRatio)};
    assert.deepEqual(size,expectedSize,'截图 PNG 尺寸等于视口乘以实际像素比');
    assert.deepEqual([bufferWidth,bufferHeight],[expectedSize.width,expectedSize.height],'绘图缓冲尺寸与截图一致');
    assert.equal(inputs.tier,shotQuality,'截图画质固定');
    assert.deepEqual(inputs.clock,[clockStart,clockStart,shotMonotonicMs],'截图合成时钟固定');
    assert.deepEqual(inputs.position,position,'截图使用指定落点');
    assert.equal(inputs.facing,shotFacing,'截图镜头使用指定朝向');
    assert.equal(inputs.contextLost,false,'WebGL 上下文可用');
    assert.equal(inputs.appearance,'webm','截图使用立绘角色：'+JSON.stringify(inputs));
  }
  assert.deepEqual(second.inputs,first.inputs,'两次立绘截图的渲染输入一致');
  assert.ok(pixelsMatch,'同版本固定镜头的两张立绘截图不一致，外观对比不可测');
  if (output) {
    mkdirSync(output,{recursive:true});
    const created = [];
    try {
      for (const [i,{image}] of shots.entries()) {
        const path = join(output,`webm-${i+1}.png`);
        const fd = openSync(path,'wx');
        created.push(path);
        try { writeFileSync(fd,image.toPNG()); }
        finally { closeSync(fd); }
      }
    } catch (error) {
      for (const path of created) rmSync(path,{force:true});
      throw error;
    }
  }
}

async function main() {
  const scenarios = [
    ['落点、旧回包与显示时钟',movement], ['合成投屏',television],
    ['3D 记忆板',memoryBoard], ['立绘外观',spriteAppearance]
  ];
  const names = scenarios.map(([name]) => name);
  const only = process.env.ROOM_STAGE0_ONLY;
  const selected = new Set(only === undefined ? names : only.split(',').map(name => name.trim()));
  const unknown = [...selected].filter(name => !names.includes(name));
  if (unknown.length) throw Error('ROOM_STAGE0_ONLY 包含未知场景 '+JSON.stringify(unknown)+'。可用场景 '+names.join(', '));
  const room = await createRoomWindow({now:clockStart});
  const failures = [];
  try {
    for (const [label, check] of scenarios) {
      if (!selected.has(label)) continue;
      try {
        if (room.rendererFailure) throw room.rendererFailure;
        const result = await Promise.race([room.rendererGone,check(room)]);
        if (room.rendererFailure) throw room.rendererFailure;
        console.log(label,result ?? '通过');
      } catch (error) {
        failures.push(error);
        console.error(label,error.stack);
        if (room.rendererFailure) break;
      }
    }
  } finally { await room.close(); }
  if (failures.length) throw Error('Room 窗口失败场景数 '+failures.length);
}

if (require.main === module || (process.argv[1] && resolve(process.argv[1]) === __filename)) {
  // Closing the test window must leave time for main() to report its result.
  app.on('window-all-closed', () => {});
  main().then(() => app.exit(0), error => {
    console.error(error.stack);
    app.exit(1);
  });
}
