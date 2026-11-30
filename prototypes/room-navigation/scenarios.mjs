import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { buildRoute, HOME_LAYOUT } from '../../vendor/feiyu-room-template/home-state.js';
import { contains, geometry, length, samePoint } from './geometry.mjs';
import { checkRestart, checkWake } from './route-clock.mjs';

const sofa = 'living.sofa', bed = 'her_room.bed', tv = 'living.tv';
const probes = {
  'sofa-north': [6.3, 4.45], 'sofa-south': [6.3, 6.5], 'sofa-west': [4.85, 5.16], 'sofa-east': [7.78, 5.3],
  'bed-west': [9.6, 1.45], 'bed-south': [10.7, 3.1], 'bed-east': [12.86, 2.72],
  'tv-north': [6.5, 1.35], 'tv-south': [6.3, 6.7], 'tv-west': [5.05, 3.1], 'tv-east': [7.5, 3.3],
};

const at = (layout, id) => ({ pos: layout.points[id].use, atPoint: id, using: true });
const ends = pos => ({ use: pos, approach: [pos] });

function withProbes(layout) {
  return { ...layout, points: { ...layout.points,
    ...Object.fromEntries(Object.entries(probes).map(([id, pos]) => [id, ends(pos)])),
  } };
}

function checkedPath({ nav, layout, map }, origin, target, result = nav.path(origin, target)) {
  assert.ok(result.segments?.length, `${origin.atPoint ?? origin.pos} → ${target}: ${result.unreachable ?? 'empty path'}`);
  assert.ok(result.segments.some(({ kind }) => kind === 'approach'), '路径含接近段');
  let cursor = origin.pos;
  const targetPoint = layout.points[target];
  const all = [cursor];
  for (const [index, { kind, points }] of result.segments.entries()) {
    assert.ok(points.length >= 2 && samePoint(points[0], cursor), '连续分段');
    assert.ok(['approach', 'entry'].includes(kind));
    let owner;
    if (kind === 'entry') {
      assert.equal(points.length, 2, '进出段直接连接两个端点');
      if (index === 0) {
        const occupied = map.furniture.filter(({ rect }) => contains(origin.pos, rect));
        assert.equal(occupied.length, 1, '脱困起点只在一件家具的占地内');
        assert.ok(map.walkable(points[1]), '脱困终点可走');
        owner = occupied[0].id;
      } else {
        assert.equal(index, result.segments.length - 1, '进入段位于末尾');
        assert.ok(targetPoint.owner, '进入段有所属家具');
        assert.ok(map.walkable(points[0]) && targetPoint.approach.some(pos => samePoint(pos, points[0])),
          '进入段从声明的可走接近点出发');
        owner = targetPoint.owner;
      }
    }
    for (let i = 1; i < points.length; i++) {
      assert.ok(map.clear(points[i - 1], points[i], owner),
        `${kind} 段碰撞：${points[i - 1]} → ${points[i]}`);
      if (!samePoint(all.at(-1), points[i])) all.push(points[i]);
    }
    cursor = points.at(-1);
  }
  assert.ok(samePoint(cursor, targetPoint.use), '抵达实际使用位');
  return { points: all, segments: result.segments };
}

// 先检查两轴上的投影，再用线段所在直线分离矩形，独立于导航的碰撞实现。
function avoidsRectangle(points, [x0, z0, x1, z1], name) {
  const corners = [[x0, z0], [x0, z1], [x1, z0], [x1, z1]];
  for (const [i, [bx, bz]] of points.slice(1).entries()) {
    const [ax, az] = points[i];
    const separateX = Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1;
    const separateZ = Math.max(az, bz) < z0 || Math.min(az, bz) > z1;
    if (separateX || separateZ) continue;
    const sides = corners.map(([x, z]) => (bx - ax) * (z - az) - (bz - az) * (x - ax));
    assert.ok(sides.every(side => side < 0) || sides.every(side => side > 0), `路线穿过${name}`);
  }
}

function checkReachability(context, origin, targets) {
  const unreachable = targets.filter(target => {
    const result = context.nav.path(origin, target);
    if (result.unreachable !== undefined) {
      assert.deepEqual(result, { unreachable: 'no-route' }, target);
      return true;
    }
    checkedPath(context, origin, target, result);
    return false;
  });
  if (unreachable.length) return { unreachable, reason: `no-route: ${unreachable.join(', ')}` };
}

function crossDoor(layout, points, id) {
  const { axis, fixed, opening: [from, to] } = layout.doors.find(door => door.id === id);
  const normal = axis === 'x' ? 1 : 0, tangent = 1 - normal;
  const radius = layout.clearance.radius;
  const crossings = points.slice(1).flatMap((b, i) => {
    const a = points[i];
    if (!(Math.min(a[normal], b[normal]) <= fixed && fixed < Math.max(a[normal], b[normal]))) return [];
    const t = (fixed - a[normal]) / (b[normal] - a[normal]);
    return [a[tangent] + (b[tangent] - a[tangent]) * t];
  });
  // The same axis can also be crossed far from this doorway (e.g. in the garden).
  assert.ok(crossings.some(t => t >= from + radius && t <= to - radius), `穿过 ${id} 门净宽`);
}

function withNavigator(create, layout, run) {
  const nav = create(layout);
  try {
    return run({ nav, layout, map: geometry(layout) });
  } finally {
    nav.dispose();
  }
}

function synthetic(layout, rects, from = [0.8, 1.5], to = [5.2, 1.5]) {
  return {
    ...layout, rooms: [{ rect: [0, 0, 6, 3] }], outdoorFloor: [], walls: [], doors: [],
    fixedObstacles: rects.map((rect, i) => ({ id: `wall-${i}`, rect })), furniture: [],
    points: { from: ends(from), to: ends(to) },
  };
}

const checkDirections = (target, directions, owner) => ({ layout, ...context }) => {
  for (const id of directions) {
    const inward = checkedPath({ layout, ...context }, at(layout, id), target);
    const outward = checkedPath({ layout, ...context }, at(layout, target), id);
    assert.equal(inward.segments.at(-1).kind, owner ? 'entry' : 'approach', id);
    assert.equal(outward.segments[0].kind, owner ? 'entry' : 'approach', id);
    if (id === 'tv-south') {
      // world.js:1149-1153 的桌面矩形加上 0.18 m 留边。
      avoidsRectangle(inward.points, [5.54, 3.37, 7.06, 4.33], '茶几');
    }
  }
};

function editDoor(create, context) {
  const { layout } = context;
  const from = at(layout, 'foyer.door');
  const blocked = [bed, 'her_room.bedside'];
  const shelf = 'living.shelf';
  for (const target of [...blocked, shelf]) checkedPath(context, from, target);
  const { fixed, opening: [x0, x1] } = layout.doors.find(({ id }) => id === 'bedroom');
  const edited = {
    ...layout, furniture: [...layout.furniture, { id: 'door-blocker', rect: [x0, fixed - 0.2, x1, fixed + 0.2] }],
  };
  const rebuildStart = performance.now();
  const candidate = create(edited);
  const rebuildMs = performance.now() - rebuildStart;
  try {
    const map = geometry(edited);
    const validationStart = performance.now();
    for (const target of blocked) assert.deepEqual(candidate.path(from, target), { unreachable: 'no-route' }, target);
    checkedPath({ layout: edited, nav: candidate, map }, from, shelf);
    const validationMs = performance.now() - validationStart;
    return { rebuildMs, validationMs, blocked };
  } finally {
    candidate.dispose();
  }
}

export function runScenarios(create, fixture) {
  const layout = withProbes(fixture);
  const narrow = gap => synthetic(layout, [[2.9, 0, 3.1, 1.5 - gap / 2], [2.9, 1.5 + gap / 2, 3.1, 3]],
    [0.8, 0.9], [5.2, 1.9]);
  const corner = synthetic(layout, [[2.24, .6, 3.74, 2.25]], [1, .8], [5, 2.2]);
  const edit = {};
  const cases = [
    ['床与三个方向的站位往返', checkDirections(bed, ['bed-west', 'bed-south', 'bed-east'], 'bed')],
    ['沙发与四个方向的站位往返', checkDirections(sofa, ['sofa-north', 'sofa-south', 'sofa-west', 'sofa-east'], 'sofa')],
    ['电视位四侧往返及茶几避让', checkDirections(tv, ['tv-north', 'tv-south', 'tv-west', 'tv-east'])],
    ['书架靠近及原位返回', context => {
      checkedPath(context, at(layout, 'living.rug'), 'living.shelf');
      checkedPath(context, at(layout, 'living.shelf'), 'living.rug');
    }],
    ['卧室门及阳台通道', context => {
      const route = checkedPath(context, at(layout, bed), 'balcony.rail');
      crossDoor(layout, route.points, 'bedroom');
      crossDoor(layout, route.points, 'balcony');
    }],
    ['玄关到阳台躺椅并绕开花盆', context => {
      const { points } = checkedPath(context, at(layout, 'foyer.door'), 'balcony.chair');
      crossDoor(layout, points, 'balcony');
      // world.js:1565,1631 的门边花盆按盆底外接矩形加上 0.18 m 留边。
      avoidsRectangle(points, [5.26, 7.61, 5.94, 8.29], '门边花盆');
    }],
    ['玄关到卫生间洗手台、马桶和淋浴', context => {
      const origin = at(layout, 'foyer.door');
      const spots = ['sink', 'toilet', 'shower'];
      for (const spot of spots) {
        const legacy = buildRoute(origin.pos, HOME_LAYOUT.spots.foyer.door, { room: 'bathroom', spot }, 0);
        assert.ok(legacy, `旧路线可达 ${spot}`);
        assert.deepEqual(legacy.points.at(-1), layout.points[`bathroom.${spot}`].use);
        crossDoor(layout, legacy.points, 'bathroom');
      }
      return checkReachability(context, origin, spots.map(spot => `bathroom.${spot}`));
    }],
    ['玄关、小径和菜园门双向连通', context => {
      for (const [from, to] of [['laundry.washer', 'garden.plot7'], ['garden.plot7', 'laundry.washer']]) {
        const route = checkedPath(context, at(layout, from), to);
        crossDoor(layout, route.points, 'foyer');
        crossDoor(layout, route.points, 'garden');
      }
    }],
    ['窄于角色的门明确不可达', () => withNavigator(create, narrow(.28), ({ layout, nav }) => {
      assert.deepEqual(nav.path(at(layout, 'from'), 'to'), { unreachable: 'no-route' });
    })],
    ['足够角色通过的窄门', () => withNavigator(create, narrow(.56), context => {
      checkedPath(context, at(context.layout, 'from'), 'to');
    })],
    ...[42, 43, 44, 45, 46, 47, 48].map(cm => [`临界门宽 0.${cm} m`, () => {
      return withNavigator(create, narrow(cm / 100), context =>
        checkReachability(context, at(context.layout, 'from'), ['to']));
    }]),
    ['斜角和拉直后的连续碰撞', () => withNavigator(create, corner, context => {
      const origin = at(context.layout, 'from');
      const end = context.layout.points.to.use;
      assert.ok(!context.map.clear(origin.pos, end), '对角捷径穿透障碍');
      const { points } = checkedPath(context, origin, 'to');
      assert.ok(points.length > 2 && length(points) > length([origin.pos, end]));
    })],
    ['家具里面的自由落点能脱困', context => {
      const route = checkedPath(context, { pos: [6.5, 5.2] }, 'living.shelf');
      assert.equal(route.segments[0].kind, 'entry');
      assert.ok(contains(route.points[0], layout.furniture.find(({ id }) => id === 'sofa').rect));
    }],
    ['堵门编辑被拒并记录两段耗时', context => {
      Object.assign(edit, editDoor(create, context));
      assert.deepEqual(edit.blocked, ['her_room.bed', 'her_room.bedside']);
      checkedPath(context, at(layout, 'foyer.door'), bed);
    }],
    ['只有同点位同坐标且正在使用才返回空路径', ({ nav, ...context }) => {
      const origin = at(layout, sofa);
      assert.deepEqual(nav.path(origin, sofa), { segments: [] });
      const sameCoordinates = checkedPath({ ...context, nav }, { ...origin, using: false }, sofa);
      assert.deepEqual(sameCoordinates.segments.map(({ kind }) => kind), ['entry', 'approach', 'entry']);
      const differentCoordinates = { ...origin, pos: [6.5, 5.2] };
      checkedPath({ ...context, nav }, differentCoordinates, sofa);
    }],
    ['未知点和地图外起点明确不可达', ({ nav }) => {
      assert.deepEqual(nav.path(at(layout, sofa), 'missing'), { unreachable: 'unknown-point' });
      assert.deepEqual(nav.path(at(layout, sofa), '__proto__'), { unreachable: 'unknown-point' });
      assert.deepEqual(nav.path({ pos: [500, 500] }, bed), { unreachable: 'no-route' });
    }],
    ['按绝对路线时钟重启并抵达', context => {
      checkRestart(checkedPath(context, at(layout, sofa), bed).points);
    }],
    ['途中叫醒保留实际位置、朝向和现行视图高度', context => {
      checkWake(checkedPath(context, at(layout, sofa), bed).points);
    }],
  ];
  return withNavigator(create, layout, context => ({
    scenarios: cases.map(([name, run]) => {
      try {
        const outcome = run(context);
        return { name, ok: !outcome, ...outcome };
      } catch (error) {
        return { name, ok: false, reason: error.message };
      }
    }),
    edit,
  }));
}
