import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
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

function checkedPath({ nav, layout, map }, origin, target) {
  const result = nav.path(origin, target);
  assert.ok(result.segments?.length, `${origin.atPoint ?? origin.pos} → ${target}: ${result.unreachable ?? 'empty path'}`);
  let cursor = origin.pos;
  const occupied = map.furniture.find(({ rect }) => contains(origin.pos, rect));
  const targetPoint = layout.points[target];
  const all = [cursor];
  for (const [index, { kind, points }] of result.segments.entries()) {
    assert.ok(points.length >= 2 && samePoint(points[0], cursor), '连续分段');
    assert.ok(['approach', 'entry'].includes(kind));
    const owner = kind === 'entry' && (index === 0 ? occupied?.id
      : index === result.segments.length - 1 ? targetPoint.owner : null);
    if (kind === 'entry') assert.ok(owner, '进出段有且只有一个所属家具');
    for (let i = 1; i < points.length; i++) {
      assert.ok(map.clear(points[i - 1], points[i], owner || undefined),
        `${kind} 段碰撞：${points[i - 1]} → ${points[i]}`);
      if (!samePoint(all.at(-1), points[i])) all.push(points[i]);
    }
    cursor = points.at(-1);
  }
  assert.ok(samePoint(cursor, targetPoint.use), '抵达实际使用位');
  return { points: all, segments: result.segments };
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
  }
};

function editDoor(create, { layout, nav }) {
  const from = at(layout, 'foyer.door');
  const required = ['her_room.bed', 'her_room.bedside', 'living.shelf'];
  assert.ok(required.every(id => nav.path(from, id).segments), '编辑前均可达');
  const { fixed, opening: [x0, x1] } = layout.doors.find(({ id }) => id === 'bedroom');
  const edited = {
    ...layout, furniture: [...layout.furniture, { id: 'door-blocker', rect: [x0, fixed - 0.2, x1, fixed + 0.2] }],
  };
  const rebuildStart = performance.now();
  const candidate = create(edited);
  const rebuildMs = performance.now() - rebuildStart;
  try {
    const validationStart = performance.now();
    const blocked = required.filter(id => candidate.path(from, id).unreachable);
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
      checkedPath(context, at(layout, 'foyer.door'), 'her_room.bed');
    }],
    ['已在使用位与同坐标的自由落点有别', ({ nav, ...context }) => {
      const origin = at(layout, sofa);
      assert.deepEqual(nav.path(origin, sofa), { segments: [] });
      const sameCoordinates = checkedPath({ ...context, nav }, { ...origin, using: false }, sofa);
      assert.deepEqual(sameCoordinates.segments.map(({ kind }) => kind), ['entry', 'approach', 'entry']);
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
        run(context);
        return { name, ok: true };
      } catch (error) {
        return { name, ok: false, reason: error.message };
      }
    }),
    edit,
  }));
}
