import { read, vertexNeighbours, vertexNormals, type TriMesh } from './mesh-build';
import type { CurveDef } from './profile-mover';
import { add, cross, dot, length, normalize, rotateAbout, scale, sub, type Vec3 } from './vec3';

/**
 * Curves around one part of a character (rings across it, meridians along
 * it), placed by a polyline through the part, usually its bones.
 */
export type RingSpec = {
  name: string;
  /** Polyline through the inside of the part, such as its joint positions. */
  chain: Vec3[];
  /** Arc-length fractions along `chain` near which the rings go. */
  rings: number[];
  /** Angle 0 around the chain points along this direction, projected off the chain. */
  reference: Vec3;
  /** Angles of the knots around each ring, in degrees, in order around the ring. */
  angles: number[];
  /** Indices into `angles` that get meridians; all of them when left out. */
  meridians?: number[];
  /** 0 for a knot that follows the rig rigidly, 1 for the wobbliest. */
  softness: (ring: number, angle: number) => number;
};

export type KnotInfo = {
  vertex: number;
  /** Name of the ring spec the knot belongs to. */
  part: string;
  /** Ring index within its spec. */
  ring: number;
  /** Index into the spec's angles. */
  meridian: number;
  softness: number;
  /** Direction from the ring's centre to the knot, across the chain, in the rest pose. */
  outward: Vec3;
};

/**
 * Lays a curvenet along the edge loops of a mostly-quad mesh, the way an
 * artist would draw it on the wireframe. The triangles are paired back into
 * the quads they were split from; then
 *
 * - each ring is the edge loop that crosses the chain near its position,
 *   started from where a ray from the chain leaves the surface;
 * - each meridian is the edge loop leaving a ring knot along the chain, walked
 *   until it meets the next ring, which places that ring's knot.
 *
 * So every curve runs exactly along mesh edges, curves meet only at knots, and
 * a knot is a vertex with four edges: two for its ring, two for its meridian.
 * A meridian that runs into an irregular vertex or another curve is dropped.
 *
 * @param blocked Vertices no curve may use, such as pinned ones.
 */
export function buildCurvenet(mesh: TriMesh, specs: RingSpec[], blocked: Iterable<number> = []) {
  const loops = createEdgeLoops(mesh);
  const used = new Set<number>(blocked);
  const knotVertices: number[] = [];
  const knots: KnotInfo[] = [];
  const curves: CurveDef[] = [];
  const knotAt = new Map<number, number>();

  const addKnot = (vertex: number, info: Omit<KnotInfo, 'vertex'>) => {
    const existing = knotAt.get(vertex);

    if (existing !== undefined) {
      return existing;
    }

    knotVertices.push(vertex);
    knots.push({ ...info, vertex });
    knotAt.set(vertex, knotVertices.length - 1);
    return knotVertices.length - 1;
  };

  for (const spec of specs) {
    const allFrames = spec.rings.map((t) => chainFrame(spec.chain, t));
    const reference = (axis: Vec3) => normalize(sub(spec.reference, scale(axis, dot(spec.reference, axis))));
    /** Angle of a vertex around the chain at a ring, in degrees, from the reference direction. */
    const angleAt = (center: Vec3, axis: Vec3, v: number) => {
      const d = sub(read(mesh.positions, v), center);
      const ref = reference(axis);
      return (Math.atan2(dot(cross(ref, d), axis), dot(ref, d)) * 180) / Math.PI;
    };
    // Rings: at each level, the edge loop across the chain where a ray from
    // it leaves the surface; closed where the mesh has one, else the longest
    // arc, and then more arcs from the other sides the first one missed, since
    // loops often break where limbs join or along a seam. A level with no
    // loop at all is left out.
    const found = allFrames.flatMap(({ center, axis }) => {
      const arcs: { path: number[]; closed: boolean }[] = [];
      const covered = (angle: number) =>
        arcs.some((arc) => arc.closed || arc.path.some((v) => angleGap(angleAt(center, axis, v), angle) < ANGLE_TOLERANCE));

      for (const angle of [spec.angles[0]!, ...SIDE_ANGLES.map((x) => spec.angles[0]! + x)]) {
        if (covered(angle)) {
          continue;
        }

        const direction = rotateAbout(reference(axis), axis, (angle * Math.PI) / 180);
        const hit = castRay(mesh, center, direction);
        const ring = hit && loops.ringAround(hit, center, axis, (v) => !used.has(v));

        if (ring) {
          ring.path.forEach((v) => used.add(v));
          arcs.push(ring);
        }
      }

      return arcs.length > 0 ? [{ frame: { center, axis }, arcs }] : [];
    });
    const frames = found.map((f) => f.frame);
    const levels = found.map((f) => f.arcs);
    const angleOf = (r: number, v: number) => angleAt(frames[r]!.center, frames[r]!.axis, v);

    /** The vertex of a level nearest an angle, or undefined when none of its arcs reach it. */
    const nearestOnRing = (r: number, angle: number) => {
      let best: number | undefined;
      let bestError = Infinity;

      for (const arc of levels[r]!) {
        for (const v of arc.path) {
          const e = angleGap(angleOf(r, v), angle);

          if (e < bestError && (arc.closed || e < ANGLE_TOLERANCE)) {
            bestError = e;
            best = v;
          }
        }
      }

      return best;
    };

    // Meridians: from each knot of a ring, the edge loop along the chain to
    // the next ring, whose knot it places.
    const meridianWalks = spec.angles.map(() => [] as number[][]);
    const knotOfRing = frames.map(() => new Map<number, number>());
    const place = (r: number, a: number, angle: number) => {
      const v = nearestOnRing(r, angle);

      if (v !== undefined) {
        knotOfRing[r]!.set(a, v);
      }
    };

    if (frames.length > 0) {
      spec.angles.forEach((angle, a) => place(0, a, angle));
    }

    for (let r = 0; r + 1 < frames.length; r++) {
      const target = new Set(levels[r + 1]!.flatMap((arc) => arc.path));
      const up = normalize(sub(frames[r + 1]!.center, frames[r]!.center));

      spec.angles.forEach((_, a) => {
        if (spec.meridians && !spec.meridians.includes(a)) {
          return;
        }

        const from = knotOfRing[r]!.get(a);
        const walk = from === undefined ? null : loops.walkToward(from, up, target, used);

        if (walk) {
          walk.slice(1, -1).forEach((v) => used.add(v));
          meridianWalks[a]!.push(walk);
          knotOfRing[r + 1]!.set(a, walk[walk.length - 1]!);
        }
      });

      // Knots no meridian placed go where their angle says.
      spec.angles.forEach((angle, a) => {
        if (!knotOfRing[r + 1]!.has(a)) {
          place(r + 1, a, angle);
        }
      });
    }

    levels.forEach((arcs, r) => {
      for (const ring of arcs) {
        const onArc = new Set(ring.path);
        const kept = spec.angles.flatMap((angle, a) => {
          const vertex = knotOfRing[r]!.get(a);
          return vertex !== undefined && onArc.has(vertex) ? [{ angle, a, vertex }] : [];
        });
        const path = ring.path;

        // A closed ring needs three knots for its spline to go round; an arc
        // ends at knots.
        const extra = ring.closed ? [0, 1, 2].map((i) => path[Math.floor((i * path.length) / 3)]!) : [path[0]!, path[path.length - 1]!];

        for (const vertex of extra) {
          if (ring.closed && kept.length >= 3) {
            break;
          }

          if (!kept.some((k) => k.vertex === vertex)) {
            kept.push({ angle: angleOf(r, vertex), a: -1, vertex });
          }
        }

        const ids = kept.map(({ angle, a, vertex }) => {
          const { center, axis } = frames[r]!;
          const d = sub(read(mesh.positions, vertex), center);
          return addKnot(vertex, {
            part: spec.name,
            ring: r,
            meridian: a,
            softness: spec.softness(r, angle),
            outward: normalize(sub(d, scale(axis, dot(d, axis))))
          });
        });
        curves.push(ringCurve(ring.path, ring.closed, ids, knotVertices));
      }
    });

    // Consecutive walks of one meridian join into one open curve through its knots.
    for (const walks of meridianWalks) {
      let current: number[] = [];
      const flush = () => {
        if (current.length > 1) {
          curves.push({ closed: false, knots: current.filter((v) => knotAt.has(v)).map((v) => knotAt.get(v)!), vertices: current });
        }

        current = [];
      };

      for (const walk of walks) {
        if (current[current.length - 1] === walk[0]) {
          current.push(...walk.slice(1));
        } else {
          flush();
          current = [...walk];
        }
      }

      flush();
    }
  }

  return { knotVertices, knots, curves };
}

/**
 * A ring as a curve: a closed loop starts at its first knot in loop order; an
 * open arc runs from its first knot to its last.
 */
function ringCurve(path: number[], closed: boolean, ids: number[], knotVertices: number[]): CurveDef {
  const position = new Map(path.map((v, i) => [v, i]));
  const ordered = [...new Set(ids)].sort((a, b) => position.get(knotVertices[a]!)! - position.get(knotVertices[b]!)!);
  const first = position.get(knotVertices[ordered[0]!]!)!;

  if (closed) {
    return { closed: true, knots: ordered, vertices: [...path.slice(first), ...path.slice(0, first)] };
  }

  const last = position.get(knotVertices[ordered[ordered.length - 1]!]!)!;
  return { closed: false, knots: ordered, vertices: path.slice(first, last + 1) };
}

/**
 * Edge loops of a triangulated quad mesh. Triangle pairs are merged back into
 * quads, squarest first, which leaves each regular vertex with four quad
 * edges; a loop goes straight through such a vertex to the opposite edge and
 * stops at irregular ones.
 */
function createEdgeLoops(mesh: TriMesh) {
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

  // Straight through a regular vertex; through an irregular one, along its
  // straightest edge if that is straight enough, as a modeller's loop
  // selection does across small poles.
  const opposite = (v: number, from: number) => {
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

  /** Walks the edge loop from `start` through `next` until it closes, meets an irregular vertex, or `stop` says so. */
  const walk = (start: number, next: number, stop: (v: number) => boolean) => {
    const path = [start];
    const seen = new Set(path);
    let previous = start;
    let current = next;

    while (current >= 0 && path.length < MAX_LOOP) {
      if (current === start) {
        return { path, closed: true };
      }

      if (stop(current) || seen.has(current)) {
        break;
      }

      path.push(current);
      seen.add(current);
      const after = opposite(current, previous);
      previous = current;
      current = after;
    }

    return { path, closed: false };
  };

  return {
    /**
     * The edge loop through a vertex near `hit` that runs across `axis`:
     * closed where the mesh has such a loop, else the longest arc ending at
     * irregular vertices; in either case staying within reach of the ring's plane.
     */
    ringAround(hit: Vec3, center: Vec3, axis: Vec3, allowed: (v: number) => boolean) {
      const seeds = [...neighbours.keys()]
        .filter(allowed)
        .sort((x, y) => length(sub(read(positions, x), hit)) - length(sub(read(positions, y), hit)))
        .slice(0, SEED_COUNT);
      const stop = (v: number) => !allowed(v) || Math.abs(dot(sub(read(positions, v), center), axis)) > MAX_DRIFT;
      let bestArc: number[] = [];

      for (const seed of seeds) {
        const across = [...quadNeighbours[seed]!].sort(
          (x, y) => Math.abs(dot(direction(seed, x), axis)) - Math.abs(dot(direction(seed, y), axis))
        )[0];

        if (across === undefined) {
          continue;
        }

        const forward = walk(seed, across, stop);

        if (forward.closed && forward.path.length >= MIN_ARC) {
          return forward;
        }

        const back = opposite(seed, across);
        const backward = back >= 0 ? walk(seed, back, stop) : { path: [seed] };
        const path = [...backward.path.slice(1).reverse(), ...forward.path];

        if (path.length > bestArc.length) {
          bestArc = path;
        }
      }

      return bestArc.length >= MIN_ARC ? { path: bestArc, closed: false } : null;
    },

    /** The edge loop from `from` leaving most nearly along `up`, until it reaches a vertex of `target`. */
    walkToward(from: number, up: Vec3, target: Set<number>, used: Set<number>) {
      const next = [...quadNeighbours[from]!].sort((x, y) => dot(direction(from, y), up) - dot(direction(from, x), up))[0]!;
      const path = [from];
      let previous = from;
      let current = next;

      while (current >= 0 && path.length < MAX_LOOP) {
        if (target.has(current)) {
          path.push(current);
          return quadNeighbours[current]!.length >= 4 ? path : null;
        }

        if (used.has(current) || path.includes(current)) {
          return null;
        }

        path.push(current);
        const after = opposite(current, previous);
        previous = current;
        current = after;
      }

      return null;
    }
  };
}

/** Largest corner error from 90°, in degrees, for two triangles to count as one quad. */
const QUAD_ANGLE_TOLERANCE = 50;

/** Cosine of the sharpest turn a loop may take through an irregular vertex. */
const IRREGULAR_STRAIGHTNESS = Math.cos((35 * Math.PI) / 180);

/** How many vertices near a ring's ray are tried as the start of its loop. */
const SEED_COUNT = 80;

/** How far a ring loop may stray from its plane, in metres, before it is taken for a different loop. */
const MAX_DRIFT = 0.3;

/** Where else around a ring arcs are looked for, in degrees from its first angle, when the first loop does not close. */
const SIDE_ANGLES = [180, 90, -90];

/** Difference between two angles in degrees, from 0 to 180. */
function angleGap(a: number, b: number) {
  return Math.abs(((a - b + 540) % 360) - 180);
}

/** How far from its angle a knot on an open arc may sit, in degrees. */
const ANGLE_TOLERANCE = 25;

/** Shortest open arc accepted as a ring, in vertices. */
const MIN_ARC = 8;

/** Longest loop walked, in vertices. */
const MAX_LOOP = 400;

/** Point and tangent at arc-length fraction `t` along a polyline. */
export function chainFrame(points: Vec3[], t: number) {
  const lengths = points.slice(1).map((p, i) => length(sub(p, points[i]!)));
  let s = t * lengths.reduce((a, b) => a + b, 0);

  for (let i = 0; i < lengths.length; i++) {
    if (s <= lengths[i]! || i === lengths.length - 1) {
      const a = points[i]!;
      const axis = normalize(sub(points[i + 1]!, a));
      return { center: add(a, scale(axis, s)), axis };
    }

    s -= lengths[i]!;
  }

  throw new Error('A chain needs at least two points');
}

/** Nearest hit of a ray with the mesh's triangles at positive distance, or null. */
function castRay(mesh: TriMesh, origin: Vec3, direction: Vec3): Vec3 | null {
  const p = mesh.positions;
  const t = mesh.triangles;
  let best = Infinity;

  for (let i = 0; i < t.length; i += 3) {
    const a = read(p, t[i]!);
    const e1 = sub(read(p, t[i + 1]!), a);
    const e2 = sub(read(p, t[i + 2]!), a);
    const h = cross(direction, e2);
    const det = dot(e1, h);

    if (Math.abs(det) < 1e-12) {
      continue;
    }

    const s = sub(origin, a);
    const u = dot(s, h) / det;

    if (u < 0 || u > 1) {
      continue;
    }

    const q = cross(s, e1);
    const v = dot(direction, q) / det;

    if (v < 0 || u + v > 1) {
      continue;
    }

    const distance = dot(e2, q) / det;

    if (distance > 1e-6 && distance < best) {
      best = distance;
    }
  }

  return Number.isFinite(best) ? add(origin, scale(direction, best)) : null;
}
