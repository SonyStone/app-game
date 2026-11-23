import { read, vertexNeighbours, vertexNormals, type TriMesh } from './mesh-build';
import type { CurveDef } from './profile-mover';
import { cross, dot, length, normalize, scale, sub } from './vec3';

/**
 * Lays a curvenet over a mostly-quad mesh the way an artist would draw it on
 * the wireframe: every few edge loops in each direction, so the curves run
 * exactly along mesh edges and cover the surface in an even grid.
 *
 * The triangles are first paired back into the quads they were split from.
 * The quad edges then fall into edge loops ("strands"): a strand goes straight
 * through each vertex with four quad edges to the opposite one, through a
 * small pole along its straightest edge, and otherwise ends. Strands are
 * picked longest first; where one runs alongside an already picked strand
 * closer than `spacing`, that stretch is cut out (crossing is fine). Every
 * vertex two picked strands share, and every end of a strand, becomes a knot.
 *
 * @param options.spacing Distance between neighbouring parallel curves, in
 *   mesh units; measured on the surface, so loops crowding into a pole or a
 *   thin tail tip thin out there.
 * @param options.blocked Vertices no curve may use, such as pinned ones;
 *   strands are cut where they reach them.
 */
export function buildLoopGrid(mesh: TriMesh, options: { spacing: number; blocked?: Iterable<number> }) {
  const k = options.spacing;
  const edge = (a: number, b: number) => length(sub(read(mesh.positions, a), read(mesh.positions, b)));
  const blocked = new Set(options.blocked ?? []);
  const { quadNeighbours, strands } = edgeLoopStrands(mesh);
  const count = quadNeighbours.length;

  // Cut strands where they reach blocked vertices.
  const pieces = strands.flatMap((strand) => {
    if (!strand.vertices.some((v) => blocked.has(v))) {
      return [strand];
    }

    let vertices = strand.vertices;

    if (strand.closed) {
      const first = vertices.findIndex((v) => blocked.has(v));
      vertices = [...vertices.slice(first), ...vertices.slice(0, first)];
    }

    const runs: { vertices: number[]; closed: boolean }[] = [];
    let run: number[] = [];

    for (const v of vertices) {
      if (blocked.has(v)) {
        if (run.length > 0) {
          runs.push({ vertices: run, closed: false });
        }

        run = [];
      } else {
        run.push(v);
      }
    }

    if (run.length > 0) {
      runs.push({ vertices: run, closed: false });
    }

    return runs;
  });

  // Pick strands longest first, keeping parallel ones `k` apart.
  const distance = new Float64Array(count).fill(k);
  const picked: { vertices: number[]; closed: boolean }[] = [];
  const spread = (sources: number[]) => {
    const queue = new MinQueue();
    sources.forEach((v) => {
      distance[v] = 0;
      queue.push(v, 0);
    });

    while (queue.size > 0) {
      const [v, d] = queue.pop();

      if (d > distance[v]!) {
        continue;
      }

      for (const u of quadNeighbours[v]!) {
        const du = d + edge(v, u);

        if (du < distance[u]!) {
          distance[u] = du;
          queue.push(u, du);
        }
      }
    }
  };
  const arcLength = (vertices: number[]) => vertices.reduce((sum, v, i) => (i > 0 ? sum + edge(vertices[i - 1]!, v) : 0), 0);

  const candidates = pieces
    .map((p) => ({ ...p, length: arcLength(p.vertices) }))
    .filter((p) => p.length > 2 * k)
    .sort((a, b) => b.length - a.length);

  for (const piece of candidates) {
    // Crossing a picked strand brings this one within k of it for about k on
    // each side of the crossing; a longer stretch that close means it runs
    // alongside there, so that stretch is cut out and the rest kept.
    const near = piece.vertices.map((v) => distance[v]! > 0 && distance[v]! < k);
    const keep = near.map(() => true);

    for (let i = 0; i < near.length; ) {
      let j = i;

      while (j < near.length && near[j]) {
        j++;
      }

      if (j > i && arcLength(piece.vertices.slice(Math.max(i - 1, 0), j + 1)) > 1.5 * k) {
        keep.fill(false, i, j);
      }

      i = Math.max(j, i + 1);
    }

    if (keep.every(Boolean)) {
      picked.push(piece);
      spread(piece.vertices);
      continue;
    }

    let run: number[] = [];
    const flush = () => {
      if (arcLength(run) > 2 * k) {
        picked.push({ vertices: run, closed: false });
        spread(run);
      }

      run = [];
    };

    piece.vertices.forEach((v, i) => {
      if (keep[i]) {
        run.push(v);
      } else {
        flush();
      }
    });
    flush();
  }

  // Knots: shared vertices and the ends of open strands.
  const uses = new Int32Array(count);
  picked.forEach((p) => p.vertices.forEach((v) => uses[v]!++));
  const knotVertices: number[] = [];
  const knotOf = new Map<number, number>();
  const knotAt = (v: number) => {
    let id = knotOf.get(v);

    if (id === undefined) {
      id = knotVertices.length;
      knotVertices.push(v);
      knotOf.set(v, id);
    }

    return id;
  };

  const curves: CurveDef[] = picked.map(({ vertices, closed }) => {
    const isKnot = vertices.map((v, i) => uses[v]! > 1 || (!closed && (i === 0 || i === vertices.length - 1)));

    // A closed loop needs three knots for its spline to go round.
    if (closed) {
      for (let i = 0; isKnot.filter(Boolean).length < 3 && i < 3; i++) {
        isKnot[Math.floor((i * vertices.length) / 3)] = true;
      }
    }

    // A closed loop starts at a knot.
    const start = closed ? isKnot.indexOf(true) : 0;
    const order = closed ? [...vertices.keys()].map((i) => (i + start) % vertices.length) : [...vertices.keys()];
    const ordered = order.map((i) => vertices[i]!);
    return {
      closed,
      vertices: ordered,
      knots: order.filter((i) => isKnot[i]).map((i) => knotAt(vertices[i]!))
    };
  });

  return { knotVertices, curves };
}

/**
 * Pairs the triangles of a triangulated quad mesh back into quads, squarest
 * first, and splits the resulting quad edges into edge loops.
 */
function edgeLoopStrands(mesh: TriMesh) {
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
  const assigned = new Set<number>();

  // Straight through a regular vertex; through an irregular one, along its
  // straightest free edge if that is straight enough, as a modeller's loop
  // selection does across small poles.
  const next = (v: number, from: number) => {
    const ring = quadNeighbours[v]!;

    if (ring.length === 4) {
      const w = ring[(ring.indexOf(from) + 2) % 4]!;
      return assigned.has(edgeKey(v, w)) ? -1 : w;
    }

    const incoming = direction(from, v);
    let best = -1;
    let bestDot = IRREGULAR_STRAIGHTNESS;

    for (const w of ring) {
      const d = dot(incoming, direction(v, w));

      if (w !== from && d > bestDot && !assigned.has(edgeKey(v, w))) {
        bestDot = d;
        best = w;
      }
    }

    return best;
  };

  /** Extends `path` from its last vertex; returns whether it closed onto its first. */
  const extend = (path: number[], seen: Set<number>) => {
    while (path.length < MAX_LOOP) {
      const v = path[path.length - 1]!;
      const w = next(v, path[path.length - 2]!);

      if (w < 0) {
        return false;
      }

      assigned.add(edgeKey(v, w));

      if (w === path[0]) {
        return true;
      }

      if (seen.has(w)) {
        return false;
      }

      path.push(w);
      seen.add(w);
    }

    return false;
  };

  const strands: { vertices: number[]; closed: boolean }[] = [];

  for (let v = 0; v < count; v++) {
    for (const u of quadNeighbours[v]!) {
      if (assigned.has(edgeKey(v, u))) {
        continue;
      }

      assigned.add(edgeKey(v, u));
      const path = [v, u];
      const seen = new Set(path);

      if (extend(path, seen)) {
        strands.push({ vertices: path, closed: true });
        continue;
      }

      path.reverse();
      extend(path, seen);
      strands.push({ vertices: path, closed: false });
    }
  }

  return { quadNeighbours, strands };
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

/** Longest loop walked, in vertices. */
const MAX_LOOP = 600;
