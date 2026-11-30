import { init, NavMeshQuery } from 'recast-navigation';
import { generateSoloNavMesh } from 'recast-navigation/generators';
import { contains, expand, samePoint } from '../geometry.mjs';
import { createNavigator } from '../navigator.mjs';

export { init };

const cs = 0.04;

function triangles(map) {
  // Start from the same clearance geometry, with one extra raster cell to keep
  // Recast's contour approximation clear of the analytic collision boundary.
  const blocked = map.obstacles.map(({ rect }) => expand(rect, cs));
  const edges = (axis) => [...new Set([...map.floor, ...blocked]
    .flatMap(rect => [rect[axis], rect[axis + 2]]))].sort((a, b) => a - b);
  const xs = edges(0), zs = edges(1);
  const vertices = [], indices = [];
  for (let i = 1; i < xs.length; i++) {
    for (let j = 1; j < zs.length; j++) {
      const x0 = xs[i - 1], x1 = xs[i], z0 = zs[j - 1], z1 = zs[j];
      const center = [(x0 + x1) / 2, (z0 + z1) / 2];
      if (!map.floor.some(rect => contains(center, rect)) || blocked.some(rect => contains(center, rect))) continue;
      const offset = vertices.length / 3;
      vertices.push(x0, 0, z0, x0, 0, z1, x1, 0, z1, x1, 0, z0);
      indices.push(offset, offset + 1, offset + 2, offset, offset + 2, offset + 3);
    }
  }
  return { vertices, indices };
}

const xyz = ([x, z]) => ({ x, y: 0, z });
const xz = ({ x, z }) => [x, z];

function buildSearch(map) {
  const { vertices, indices } = triangles(map);
  const built = generateSoloNavMesh(vertices, indices, {
    cs, ch: 0.05, walkableRadius: 0, minRegionArea: 0, mergeRegionArea: 0, maxSimplificationError: 0.2,
  });
  if (!built.success) throw new Error(built.error);
  const { navMesh } = built;
  const query = new NavMeshQuery(navMesh);
  const extents = { x: 0.16, y: 0.2, z: 0.16 };
  return {
    path(start, end) {
      const from = query.findNearestPoly(xyz(start), { halfExtents: extents });
      const to = query.findNearestPoly(xyz(end), { halfExtents: extents });
      if (!from.success || !from.nearestRef || !to.success || !to.nearestRef) return null;
      const result = query.computePath(from.nearestPoint, to.nearestPoint, { halfExtents: extents });
      // Detour reports success for partial paths as well.
      if (!result.success || !result.path.length || !samePoint(xz(result.path.at(-1)), xz(to.nearestPoint))) return null;
      const points = [start, ...result.path.map(xz), end];
      return points.every((point, i) => i === 0 || map.clear(points[i - 1], point)) ? points : null;
    },
    dispose() {
      query.destroy();
      navMesh.destroy();
    },
  };
}

export function createRecast(layout) {
  return createNavigator(layout, buildSearch);
}
