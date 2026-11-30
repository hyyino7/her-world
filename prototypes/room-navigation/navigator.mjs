import { contains, geometry, length, samePoint } from './geometry.mjs';

function exits(origin, point, map) {
  if (map.walkable(origin.pos)) return [{ pos: origin.pos }];
  const occupied = map.furniture.filter(({ rect }) => contains(origin.pos, rect));
  if (occupied.length !== 1) return [];
  const { id, rect: [x0, z0, x1, z1] } = occupied[0];
  const [x, z] = origin.pos;
  const gap = 0.12;
  const candidates = origin.using && point?.owner === id && samePoint(origin.pos, point.use)
    ? point.approach
    : [[x0 - gap, z], [x1 + gap, z], [x, z0 - gap], [x, z1 + gap]];
  return candidates.filter(pos => map.walkable(pos) && map.clear(origin.pos, pos, id))
    .map(pos => ({ pos, segment: { kind: 'entry', points: [origin.pos, pos] } }));
}

export function createNavigator(layout, buildSearch) {
  const map = geometry(layout);
  const search = buildSearch(map);
  return {
    path(origin, pointId) {
      if (!Object.hasOwn(layout.points, pointId)) return { unreachable: 'unknown-point' };
      const point = layout.points[pointId];
      if (origin.using === true && origin.atPoint === pointId && samePoint(origin.pos, point.use)) {
        return { segments: [] };
      }
      const starts = exits(origin, layout.points[origin.atPoint], map);
      let best = null, shortest = Infinity;
      for (const start of starts) {
        for (const approach of point.approach) {
          if (!map.walkable(approach) || !map.clear(approach, point.use, point.owner)) continue;
          const points = search.path(start.pos, approach);
          if (!points) continue;
          const segments = [{ kind: 'approach', points }];
          if (start.segment) segments.unshift(start.segment);
          if (!samePoint(approach, point.use)) segments.push({
            kind: point.owner ? 'entry' : 'approach', points: [approach, point.use],
          });
          const total = segments.reduce((sum, segment) => sum + length(segment.points), 0);
          if (total < shortest) {
            best = { segments };
            shortest = total;
          }
        }
      }
      return best ?? { unreachable: 'no-route' };
    },
    dispose: () => search.dispose?.(),
  };
}
