import { read, vertexNeighbours, vertexNormals, type TriMesh } from './mesh-build';
import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from './vec3';

/**
 * Edge-loop tools on a triangulated quad mesh, for laying curves along the
 * wireframe the way a modeller would. The triangles are first paired back
 * into the quads they were split from (squarest first), which leaves each
 * regular vertex with four quad edges; a loop goes straight through such a
 * vertex to the opposite edge and through a small pole along its straightest
 * edge.
 */
export function createEdgeLoops(mesh: TriMesh) {

  const positions = mesh.positions;
  const triangles = mesh.triangles;
  const neighbours = vertexNeighbours(mesh);
  const normals = vertexNormals(mesh);
  const count = neighbours.length;
  const edgeKey = (a: number, b: number) => Math.min(a, b) * count + Math.max(a, b);
  const trianglesOfEdge = new Map<number, number[]>();

  for (let t = 0; t < triangles.length / 3; t++) {
    for (let c = 0; c < 3; c++) {
      const key = edgeKey(triangles[t * 3 + c]!, triangles[t * 3 + ((c + 1) % 3)]!);
      const list = trianglesOfEdge.get(key) ?? [];
      list.push(t);
      trianglesOfEdge.set(key, list);
    }
  }

  const cornerError = (o: number, a: number, b: number) => {
    const u = normalize(sub(read(positions, a), read(positions, o)));
    const w = normalize(sub(read(positions, b), read(positions, o)));
    return Math.abs((Math.acos(Math.max(-1, Math.min(1, dot(u, w)))) * 180) / Math.PI - 90);
  };
  const candidates: { error: number; key: number; pair: number[] }[] = [];

  for (const [key, pair] of trianglesOfEdge) {
    if (pair.length !== 2) {
      continue;
    }

    const a = Math.floor(key / count);
    const b = key % count;
    const apex = pair.map((t) => [0, 1, 2].map((c) => triangles[t * 3 + c]!).find((v) => v !== a && v !== b)!);
    const quad = [a, apex[0]!, b, apex[1]!];
    candidates.push({ error: Math.max(...quad.map((v, i) => cornerError(v, quad[(i + 3) % 4]!, quad[(i + 1) % 4]!))), key, pair });
  }

  candidates.sort((x, y) => x.error - y.error);
  const merged = new Set<number>();
  const diagonals = new Set<number>();

  for (const { error, key, pair } of candidates) {
    if (error > QUAD_ANGLE_TOLERANCE) {
      break;
    }

    if (!merged.has(pair[0]!) && !merged.has(pair[1]!)) {
      merged.add(pair[0]!);
      merged.add(pair[1]!);
      diagonals.add(key);
    }
  }

  // Quad edges around each vertex, in order around its normal.
  const quadNeighbours = neighbours.map((list, v) => {
    const own = list.filter((u) => !diagonals.has(edgeKey(v, u)));
    const n = normals[v]!;
    const p = read(positions, v);
    const d0 = sub(read(positions, own[0] ?? v), p);
    const ref = normalize(sub(d0, scale(n, dot(d0, n))));
    const angle = (u: number) => {
      const d = sub(read(positions, u), p);
      return Math.atan2(dot(cross(ref, d), n), dot(ref, d));
    };
    return own.sort((x, y) => angle(x) - angle(y));
  });

  const direction = (from: number, to: number) => normalize(sub(read(positions, to), read(positions, from)));
  const edgeLength = (a: number, b: number) => length(sub(read(positions, a), read(positions, b)));

  const next = (v: number, from: number) => {
    const ring = quadNeighbours[v]!;

    if (ring.length === 4) {
      return ring[(ring.indexOf(from) + 2) % 4]!;
    }

    const incoming = direction(from, v);
    let best = -1;
    let bestDot = IRREGULAR_STRAIGHTNESS;

    for (const w of ring) {
      const d = dot(incoming, direction(v, w));

      if (w !== from && d > bestDot) {
        bestDot = d;
        best = w;
      }
    }

    return best;
  };

  return {
    quadNeighbours,

    /** The vertex nearest `point` among those `allowed`. */
    nearestVertex(point: Vec3, allowed: (v: number) => boolean = () => true) {
      let best = -1;
      let bestDistance = Infinity;

      for (let v = 0; v < count; v++) {
        const d = length(sub(read(positions, v), point));

        if (d < bestDistance && allowed(v)) {
          bestDistance = d;
          best = v;
        }
      }

      return best;
    },

    /**
     * The edge loop through `start` that leaves it most nearly along
     * `heading`, walked both ways for up to `reach` (mesh units) on each
     * side, or until it closes, meets an irregular vertex it cannot pass, or
     * reaches a vertex not `allowed`.
     *
     * @returns The loop's vertices in order and whether it closed.
     */
    loopThrough(start: number, heading: Vec3, reach: number, allowed: (v: number) => boolean) {
      const first = [...quadNeighbours[start]!].sort((x, y) => Math.abs(dot(direction(start, y), heading)) - Math.abs(dot(direction(start, x), heading)))[0];

      if (first === undefined) {
        return { vertices: [start], closed: false };
      }

      const walk = (towards: number) => {
        const path = [start];
        let arc = 0;
        let previous = start;
        let current = towards;

        while (current >= 0 && allowed(current) && arc < reach) {
          if (current === start) {
            return { path, closed: true };
          }

          if (path.includes(current)) {
            break;
          }

          arc += edgeLength(previous, current);
          path.push(current);
          const after = next(current, previous);
          previous = current;
          current = after;
        }

        return { path, closed: false };
      };

      const forward = walk(first);

      if (forward.closed) {
        return { vertices: forward.path, closed: true };
      }

      const back = next(start, first);
      const backward = back >= 0 ? walk(back) : { path: [start], closed: false };
      return { vertices: [...backward.path.slice(1).reverse(), ...forward.path], closed: false };
    },

    /**
     * An edge path along a drawn stroke: the cheapest route over quad edges
     * from the vertex nearest its start to the vertex nearest its end, where
     * each edge costs its length plus a lot for straying from the stroke. Over
     * a regular patch this follows its edge loops.
     *
     * @param stroke Points on the surface, in order.
     * @returns The path, or an empty array when the ends are not connected.
     */
    pathAlong(stroke: Vec3[], allowed: (v: number) => boolean) {
      const from = this.nearestVertex(stroke[0]!, allowed);
      const to = this.nearestVertex(stroke[stroke.length - 1]!, allowed);
      const offStroke = (v: number) => distanceToPolyline(read(positions, v), stroke);
      const cost = new Float64Array(count).fill(Infinity);
      const previous = new Int32Array(count).fill(-1);
      const queue = new MinQueue();
      cost[from] = 0;
      queue.push(from, 0);

      while (queue.size > 0) {
        const [v, c] = queue.pop();

        if (v === to) {
          break;
        }

        if (c > cost[v]!) {
          continue;
        }

        for (const u of quadNeighbours[v]!) {
          if (!allowed(u)) {
            continue;
          }

          const step = edgeLength(v, u) * (1 + STROKE_STIFFNESS * (offStroke(u) + offStroke(v)));

          if (c + step < cost[u]!) {
            cost[u] = c + step;
            previous[u] = v;
            queue.push(u, c + step);
          }
        }
      }

      if (!Number.isFinite(cost[to]!) || from === to) {
        return [];
      }

      const path = [to];

      while (path[path.length - 1] !== from) {
        path.push(previous[path[path.length - 1]!]!);
      }

      return path.reverse();
    }
  };
}

export type EdgeLoops = ReturnType<typeof createEdgeLoops>;

function distanceToPolyline(p: Vec3, line: Vec3[]) {
  if (line.length === 1) {
    return length(sub(p, line[0]!));
  }

  let best = Infinity;

  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i]!;
    const d = sub(line[i + 1]!, a);
    const l2 = dot(d, d);
    const u = l2 > 0 ? Math.min(Math.max(dot(sub(p, a), d) / l2, 0), 1) : 0;
    best = Math.min(best, length(sub(p, add(a, scale(d, u)))));
  }

  return best;
}

/** Binary min-heap of (vertex, distance) pairs; stale entries are skipped by the caller. */
class MinQueue {
  private items: number[] = [];
  private keys: number[] = [];

  get size() {
    return this.items.length;
  }

  push(item: number, key: number) {
    this.items.push(item);
    this.keys.push(key);

    for (let i = this.items.length - 1; i > 0; ) {
      const parent = (i - 1) >> 1;

      if (this.keys[parent]! <= key) {
        break;
      }

      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): [number, number] {
    const top: [number, number] = [this.items[0]!, this.keys[0]!];
    const item = this.items.pop()!;
    const key = this.keys.pop()!;

    if (this.items.length > 0) {
      this.items[0] = item;
      this.keys[0] = key;

      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        let m = i;

        if (l < this.items.length && this.keys[l]! < this.keys[m]!) {
          m = l;
        }

        if (l + 1 < this.items.length && this.keys[l + 1]! < this.keys[m]!) {
          m = l + 1;
        }

        if (m === i) {
          break;
        }

        this.swap(i, m);
        i = m;
      }
    }

    return top;
  }

  private swap(a: number, b: number) {
    [this.items[a], this.items[b]] = [this.items[b]!, this.items[a]!];
    [this.keys[a], this.keys[b]] = [this.keys[b]!, this.keys[a]!];
  }
}

/** Largest corner error from 90°, in degrees, for two triangles to count as one quad. */
const QUAD_ANGLE_TOLERANCE = 50;

/** Cosine of the sharpest turn a loop may take through an irregular vertex. */
const IRREGULAR_STRAIGHTNESS = Math.cos((35 * Math.PI) / 180);

/** Extra cost per unit of distance from a drawn stroke, per unit of edge length. */
const STROKE_STIFFNESS = 60;
