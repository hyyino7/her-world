import { distance } from '../geometry.mjs';
import { createNavigator } from '../navigator.mjs';

const step = 0.08;

class OpenSet {
  entries = [];

  push(entry) {
    const heap = this.entries;
    let index = heap.length;
    heap.push(entry);
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (heap[parent].score <= entry.score) break;
      heap[index] = heap[parent];
      index = parent;
    }
    heap[index] = entry;
  }

  pop() {
    const heap = this.entries;
    const first = heap[0], tail = heap.pop();
    if (!heap.length) return first;
    let index = 0;
    while (index * 2 + 1 < heap.length) {
      let child = index * 2 + 1;
      if (heap[child + 1]?.score < heap[child].score) child++;
      if (tail.score <= heap[child].score) break;
      heap[index] = heap[child];
      index = child;
    }
    heap[index] = tail;
    return first;
  }
}

function straighten(points, clear) {
  const result = [points[0]];
  for (let start = 0; start < points.length - 1;) {
    let end = points.length - 1;
    while (end > start + 1 && !clear(points[start], points[end])) end--;
    result.push(points[end]);
    start = end;
  }
  return result;
}

function buildSearch(map) {
  const x0 = Math.min(...map.floor.map(rect => rect[0]));
  const z0 = Math.min(...map.floor.map(rect => rect[1]));
  const width = 1 + Math.floor((Math.max(...map.floor.map(rect => rect[2])) - x0) / step);
  const depth = 1 + Math.floor((Math.max(...map.floor.map(rect => rect[3])) - z0) / step);
  const nodes = Array.from({ length: width * depth }, (_, id) => {
    const pos = [x0 + (id % width) * step, z0 + Math.floor(id / width) * step];
    return map.walkable(pos) ? pos : null;
  });

  function anchors(pos) {
    const col = Math.round((pos[0] - x0) / step), row = Math.round((pos[1] - z0) / step);
    const result = [];
    for (let z = Math.max(0, row - 2); z <= Math.min(depth - 1, row + 2); z++) {
      for (let x = Math.max(0, col - 2); x <= Math.min(width - 1, col + 2); x++) {
        const id = z * width + x;
        if (nodes[id] && map.clear(pos, nodes[id])) result.push(id);
      }
    }
    return result;
  }

  return {
    path(start, end) {
      if (map.clear(start, end)) return [start, end];
      const goals = new Set(anchors(end));
      if (!goals.size) return null;
      const open = new OpenSet(), cost = new Map(), previous = new Map();
      for (const id of anchors(start)) {
        const moved = distance(start, nodes[id]);
        cost.set(id, moved);
        open.push({ id, moved, score: moved + distance(nodes[id], end) });
      }
      while (open.entries.length) {
        const { id, moved } = open.pop();
        if (moved !== cost.get(id)) continue;
        if (goals.has(id)) {
          const points = [end];
          for (let current = id; current !== undefined; current = previous.get(current)) points.push(nodes[current]);
          points.push(start);
          return straighten(points.reverse(), map.clear);
        }
        const col = id % width, row = Math.floor(id / width);
        for (let z = Math.max(0, row - 1); z <= Math.min(depth - 1, row + 1); z++) {
          for (let x = Math.max(0, col - 1); x <= Math.min(width - 1, col + 1); x++) {
            const next = z * width + x;
            if (!nodes[next]) continue;
            const nextCost = moved + distance(nodes[id], nodes[next]);
            if (nextCost >= (cost.get(next) ?? Infinity) || !map.clear(nodes[id], nodes[next])) continue;
            cost.set(next, nextCost);
            previous.set(next, id);
            open.push({ id: next, moved: nextCost, score: nextCost + distance(nodes[next], end) });
          }
        }
      }
      return null;
    },
  };
}

export function createGrid(layout) {
  return createNavigator(layout, buildSearch);
}
