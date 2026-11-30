export const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const samePoint = (a, b) => distance(a, b) < 1e-7;
export const contains = ([x, z], [x0, z0, x1, z1]) => x >= x0 && x <= x1 && z >= z0 && z <= z1;

export function expand([x0, z0, x1, z1], amount) {
  return [x0 - amount, z0 - amount, x1 + amount, z1 + amount];
}

// Clip the whole segment against a rectangle. The interval is in [0, 1].
export function clip(a, b, rect) {
  let lo = 0, hi = 1;
  for (let axis = 0; axis < 2; axis++) {
    const delta = b[axis] - a[axis];
    if (!delta) {
      if (a[axis] < rect[axis] || a[axis] > rect[axis + 2]) return null;
      continue;
    }
    const t0 = (rect[axis] - a[axis]) / delta;
    const t1 = (rect[axis + 2] - a[axis]) / delta;
    lo = Math.max(lo, Math.min(t0, t1));
    hi = Math.min(hi, Math.max(t0, t1));
    if (lo > hi) return null;
  }
  return [lo, hi];
}

function onFloor(a, b, floor) {
  if (floor.some(rect => contains(a, rect) && contains(b, rect))) return true;
  const covered = floor.map(rect => clip(a, b, rect)).filter(Boolean).sort((p, q) => p[0] - q[0]);
  let end = 0;
  for (const [lo, hi] of covered) {
    if (lo > end + 1e-9) return false;
    end = Math.max(end, hi);
  }
  return end >= 1 - 1e-9;
}

export function geometry(layout) {
  const floor = [
    ...layout.rooms.filter(({ id }) => id !== 'garden' && id !== 'yard'),
    ...layout.outdoorFloor,
  ].map(({ rect }) => rect);
  const half = layout.wallThickness.value / 2;
  const walls = layout.walls.flatMap(({ id, axis, fixed, spans }) => spans.map(([from, to]) => ({
    id, rect: axis === 'x' ? [from, fixed - half, to, fixed + half] : [fixed - half, from, fixed + half, to],
  })));
  const obstacles = [...walls, ...layout.fixedObstacles, ...layout.furniture]
    .map(({ id, rect }) => ({ id, rect: expand(rect, layout.clearance.radius) }));
  const furniture = obstacles.slice(walls.length + layout.fixedObstacles.length);
  return {
    floor, obstacles, furniture,
    walkable(pos) {
      return floor.some(rect => contains(pos, rect)) && !obstacles.some(({ rect }) => contains(pos, rect));
    },
    clear(a, b, owner) {
      return onFloor(a, b, floor) && !obstacles.some(({ id, rect }) => id !== owner && clip(a, b, rect));
    },
  };
}

export function length(points) {
  return points.slice(1).reduce((sum, point, i) => sum + distance(points[i], point), 0);
}
