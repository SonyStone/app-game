import { evalCatmullRom, spanCount } from './catmull-rom';
import { guidedPath, read, vertexNeighbours, vertexNormals, type TriMesh } from './mesh-build';
import type { CurveDef } from './profile-mover';
import { add, cross, dot, length, normalize, rotateAbout, scale, sub, type Vec3 } from './vec3';

/**
 * Rings of knots around one part of a character, placed along a polyline
 * through the part (usually its bones), plus meridians joining the rings.
 */
export type RingSpec = {
  name: string;
  /** Polyline through the inside of the part, such as its joint positions. */
  chain: Vec3[];
  /** Arc-length fractions along `chain` where the rings go. */
  rings: number[];
  /** Angle 0 of every ring points along this direction, projected off the chain. */
  reference: Vec3;
  /** Angles of the knots around each ring, in degrees. */
  angles: number[];
  /** Makes each ring an open arc through its knots in the given order, rather than a closed loop. */
  open?: boolean;
  /** Indices into `angles` that get meridians; all of them when left out. */
  meridians?: number[];
  /** Adds a knot where a ray from the last ring along the chain's end leaves the surface, joined to the last ring. */
  pole?: boolean;
  /**
   * Whether a knot may sit on this vertex. A ray that lands elsewhere (on a
   * neighbouring arm, say) is retried a few degrees to either side.
   */
  accept?: (vertex: number) => boolean;
  /** 0 for a knot that follows the rig rigidly, 1 for the wobbliest. */
  softness: (ring: number, angle: number) => number;
};

export type KnotInfo = {
  vertex: number;
  /** Name of the ring spec the knot belongs to. */
  part: string;
  /** Ring index within its spec; the pole is one past the last ring. */
  ring: number;
  /** Index into the spec's angles; −1 for the pole. */
  meridian: number;
  softness: number;
  /** Direction the knot was cast in from its ring centre, in the rest pose. */
  outward: Vec3;
};

/**
 * Lays a curvenet over a closed (or nearly closed) mesh: knots where rays from
 * each ring centre leave the surface, rings and meridians as edge paths that
 * keep near the plane each curve should lie in. Curves meet only at knots.
 *
 * @param blocked Vertices no knot or curve may use, such as pinned ones.
 * @throws Error when a ray misses the mesh or a curve finds no free path.
 */
export function buildCurvenet(
  mesh: TriMesh,
  specs: RingSpec[],
  blocked: Iterable<number> = []
): { knotVertices: number[]; knots: KnotInfo[]; curves: CurveDef[]; guides: SurfacePoint[][] } {
  const neighbours = vertexNeighbours(mesh);
  const normals = vertexNormals(mesh);
  const knotVertices: number[] = [];
  const knots: KnotInfo[] = [];
  const used = new Set<number>(blocked);
  const nearKnot = new Set<number>();
  const rings: PlannedCurve[] = [];
  const meridians: PlannedCurve[] = [];

  const addKnot = (spec: RingSpec, origin: Vec3, axis: Vec3, direction: Vec3, info: Omit<KnotInfo, 'vertex' | 'outward'>) => {
    for (const tilt of [0, 6, -6, 12, -12, 18, -18, 25, -25]) {
      const d = rotateAbout(direction, axis, (tilt * Math.PI) / 180);
      const hit = castRay(mesh, origin, d);

      if (!hit) {
        continue;
      }

      // A knot needs a free neighbour of its own for each curve through it:
      // up to four, none shared with another knot.
      const free = (u: number) => !used.has(u) && !nearKnot.has(u);
      const vertex = nearestVertex(mesh.positions, hit, (v) => free(v) && neighbours[v]!.filter(free).length >= 4);

      if (spec.accept && !spec.accept(vertex)) {
        continue;
      }

      used.add(vertex);
      neighbours[vertex]!.forEach((u) => nearKnot.add(u));
      knotVertices.push(vertex);
      knots.push({ ...info, vertex, outward: d });
      return knotVertices.length - 1;
    }

    throw new Error(`No acceptable surface point for ${spec.name}, ring ${info.ring}, knot ${info.meridian}`);
  };

  for (const spec of specs) {
    const ringKnots = spec.rings.map((t, r) => {
      const { center, axis } = chainFrame(spec.chain, t);
      const reference = normalize(sub(spec.reference, scale(axis, dot(spec.reference, axis))));
      const ids = spec.angles.map((angle, a) =>
        addKnot(spec, center, axis, rotateAbout(reference, axis, (angle * Math.PI) / 180), {
          part: spec.name,
          ring: r,
          meridian: a,
          softness: spec.softness(r, angle)
        })
      );
      rings.push({ knots: ids, closed: !spec.open });
      return { center, ids };
    });

    let pole = -1;

    if (spec.pole) {
      const last = chainFrame(spec.chain, spec.rings[spec.rings.length - 1]!);
      const axis = normalize(sub(spec.chain[spec.chain.length - 1]!, spec.chain[spec.chain.length - 2]!));
      const side = normalize(cross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
      pole = addKnot(spec, last.center, side, axis, { part: spec.name, ring: spec.rings.length, meridian: -1, softness: spec.softness(spec.rings.length, 0) });
    }

    spec.angles.forEach((_, a) => {
      if (spec.meridians && !spec.meridians.includes(a)) {
        return;
      }

      const ids = ringKnots.map((ring) => ring.ids[a]!);

      // A pole can take only as many curves as its vertex has neighbours, so
      // with many meridians every other one stops at the last ring.
      if (pole >= 0 && (spec.angles.length < 6 || a % 2 === 0)) {
        ids.push(pole);
      }

      if (ids.length < 2) {
        return;
      }

      meridians.push({ knots: ids, closed: false });
    });
  }

  const planned = [...rings, ...meridians];

  // Each curve is first a smooth Catmull-Rom spline through its knots,
  // pressed onto the surface. That is the curve as drawn; its edge path for
  // the solve follows it as closely as the mesh allows.
  const surface = createSurfaceProjector(mesh, neighbours);
  const guides = planned.map((curve) => {
    const points = curve.knots.map((k) => read(mesh.positions, knotVertices[k]!));
    const count = spanCount(points.length, curve.closed) * GUIDE_STEPS;
    return Array.from({ length: count + 1 }, (_, i) => surface.project(evalCatmullRom(points, curve.closed, i / GUIDE_STEPS)));
  });

  // Every curve leaving a knot gets its own first edge, chosen for all curves
  // at the knot together so their order around the knot matches the order of
  // the directions they leave in. Otherwise a ring could take both
  // neighbours on one side and leave a meridian no way out.
  const spans = planned.flatMap((curve, c) =>
    Array.from({ length: curve.closed ? curve.knots.length : curve.knots.length - 1 }, (_, i) => ({
      curve: c,
      from: curve.knots[i]!,
      to: curve.knots[(i + 1) % curve.knots.length]!,
      first: -1,
      last: -1
    }))
  );
  const entriesOf = knotVertices.map(() => [] as { span: (typeof spans)[number]; start: boolean }[]);

  for (const span of spans) {
    entriesOf[span.from]!.push({ span, start: true });
    entriesOf[span.to]!.push({ span, start: false });
  }

  entriesOf.forEach((entries, k) => {
    const vertex = knotVertices[k]!;
    const targets = entries.map((e) => read(mesh.positions, knotVertices[e.start ? e.span.to : e.span.from]!));
    const candidates = neighbours[vertex]!.filter((u) => !used.has(u));
    const chosen = assignAroundKnot(mesh.positions, vertex, normals[vertex]!, targets, candidates);

    if (!chosen) {
      throw new Error(`Knot ${k} (${knots[k]!.part}) has ${entries.length} curves but only ${candidates.length} free neighbours`);
    }

    entries.forEach((e, i) => {
      used.add(chosen[i]!);

      if (e.start) {
        e.span.first = chosen[i]!;
      } else {
        e.span.last = chosen[i]!;
      }
    });
  });

  const curves: CurveDef[] = planned.map((curve, c) => {
    const vertices: number[] = [knotVertices[curve.knots[0]!]!];

    spans
      .filter((span) => span.curve === c)
      .forEach((span, i) => {
        const guide = guides[c]!.slice(i * GUIDE_STEPS, (i + 1) * GUIDE_STEPS + 1).map((g) => g.point);
        const distance = new Map<number, number>();
        const offGuide = (v: number) => {
          let d = distance.get(v);

          if (d === undefined) {
            d = distanceToPolyline(read(mesh.positions, v), guide);
            distance.set(v, d);
          }

          return d;
        };
        let path: number[] | null = null;

        // Hug the guide; where earlier curves leave no way along it, detour.
        for (const stiffness of [GUIDE_STIFFNESS, GUIDE_STIFFNESS / 10, 0]) {
          try {
            path = guidedPath(mesh.positions, neighbours, span.first, span.last, offGuide, stiffness, used);
            break;
          } catch {
            continue;
          }
        }

        if (!path) {
          const knot = knots[span.from]!;
          throw new Error(`Curve of ${knot.part}, ring ${knot.ring}: no free edge path from vertex ${span.first} to ${span.last}`);
        }

        path.forEach((v) => used.add(v));
        vertices.push(...path, knotVertices[span.to]!);
      });

    if (curve.closed) {
      vertices.pop();
    }

    return { closed: curve.closed, knots: curve.knots, vertices };
  });

  return { knotVertices, knots, curves, guides };
}

/** A point on a mesh triangle, by barycentric weights of its corners. */
export type SurfacePoint = { triangle: number; weights: Vec3; point: Vec3 };

/** Position of a surface point on the same mesh with moved vertices. */
export function surfacePosition(triangles: Uint32Array, positions: ArrayLike<number>, s: SurfacePoint): Vec3 {
  let p: Vec3 = [0, 0, 0];

  for (let c = 0; c < 3; c++) {
    p = add(p, scale(read(positions, triangles[s.triangle * 3 + c]!), s.weights[c]!));
  }

  return p;
}

/** How strongly a curve's edge path keeps to its guide spline: extra cost per unit of distance from it. */
const GUIDE_STIFFNESS = 120;

/** Guide spline samples per span between knots. */
const GUIDE_STEPS = 24;

type PlannedCurve = { knots: number[]; closed: boolean };

function distanceToPolyline(p: Vec3, line: Vec3[]) {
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

/**
 * Closest points on a mesh: the nearest vertex first, then the triangles
 * around it and its neighbours.
 */
function createSurfaceProjector(mesh: TriMesh, neighbours: number[][]) {
  const trianglesOf: number[][] = neighbours.map(() => []);

  for (let t = 0; t < mesh.triangles.length / 3; t++) {
    for (let c = 0; c < 3; c++) {
      trianglesOf[mesh.triangles[t * 3 + c]!]!.push(t);
    }
  }

  return {
    project(p: Vec3): SurfacePoint {
      const near = nearestVertex(mesh.positions, p, () => true);
      const candidates = new Set<number>();

      for (const v of [near, ...neighbours[near]!]) {
        trianglesOf[v]!.forEach((t) => candidates.add(t));
      }

      let best: SurfacePoint | null = null;
      let bestDistance = Infinity;

      for (const t of candidates) {
        const corners = [0, 1, 2].map((c) => read(mesh.positions, mesh.triangles[t * 3 + c]!)) as [Vec3, Vec3, Vec3];
        const weights = closestOnTriangle(p, ...corners);
        const point = add(add(scale(corners[0], weights[0]), scale(corners[1], weights[1])), scale(corners[2], weights[2]));
        const d = length(sub(point, p));

        if (d < bestDistance) {
          bestDistance = d;
          best = { triangle: t, weights, point };
        }
      }

      return best!;
    }
  };
}

/** Barycentric weights of the point of triangle abc closest to p (Ericson, Real-Time Collision Detection 5.1.5). */
function closestOnTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);

  if (d1 <= 0 && d2 <= 0) {
    return [1, 0, 0];
  }

  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);

  if (d3 >= 0 && d4 <= d3) {
    return [0, 1, 0];
  }

  const vc = d1 * d4 - d3 * d2;

  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [1 - v, v, 0];
  }

  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);

  if (d6 >= 0 && d5 <= d6) {
    return [0, 0, 1];
  }

  const vb = d5 * d2 - d1 * d6;

  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [1 - w, 0, w];
  }

  const va = d3 * d6 - d5 * d4;

  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [0, 1 - w, w];
  }

  const denominator = 1 / (va + vb + vc);
  const v = vb * denominator;
  const w = vc * denominator;
  return [1 - v - w, v, w];
}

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

function nearestVertex(positions: Float64Array, point: Vec3, allowed: (v: number) => boolean) {
  let best = -1;
  let bestDistance = Infinity;

  for (let v = 0; v < positions.length / 3; v++) {
    const d = length(sub(read(positions, v), point));

    if (d < bestDistance && allowed(v)) {
      bestDistance = d;
      best = v;
    }
  }

  return best;
}

/**
 * Picks one neighbour of a knot for each curve leaving it, keeping the curves'
 * cyclic order around the knot normal and pointing each as close as possible
 * towards its next knot. Returns null when there are fewer neighbours than curves.
 */
function assignAroundKnot(positions: Float64Array, vertex: number, normal: Vec3, targets: Vec3[], candidates: number[]) {
  if (candidates.length < targets.length) {
    return null;
  }

  const origin = read(positions, vertex);
  const reference = normalize(sub(sub(targets[0]!, origin), scale(normal, dot(sub(targets[0]!, origin), normal))));
  const angleOf = (p: Vec3) => {
    const d = sub(p, origin);
    const a = Math.atan2(dot(cross(reference, d), normal), dot(reference, d));
    return a < 0 ? a + Math.PI * 2 : a;
  };
  const targetOrder = targets.map((t, i) => ({ i, a: angleOf(t) })).sort((x, y) => x.a - y.a);
  const ring = candidates.map((v) => ({ v, a: angleOf(read(positions, v)) })).sort((x, y) => x.a - y.a);
  const n = ring.length;
  const m = targetOrder.length;
  let best: number[] | null = null;
  let bestCost = Infinity;

  // Try every starting neighbour for the first curve, then place the others in
  // increasing cyclic order by dynamic programming over the remaining slots.
  for (let offset = 0; offset < n; offset++) {
    const slots = Array.from({ length: n }, (_, j) => ring[(offset + j) % n]!);
    const cost = (e: number, j: number) => 1 - Math.cos(slots[j]!.a - targetOrder[e]!.a);
    const table = Array.from({ length: m }, () => new Float64Array(n).fill(Infinity));
    const from = Array.from({ length: m }, () => new Int32Array(n).fill(-1));
    table[0]![0] = cost(0, 0);

    for (let e = 1; e < m; e++) {
      for (let j = e; j < n; j++) {
        for (let prev = e - 1; prev < j; prev++) {
          const c = table[e - 1]![prev]! + cost(e, j);

          if (c < table[e]![j]!) {
            table[e]![j] = c;
            from[e]![j] = prev;
          }
        }
      }
    }

    let end = -1;

    for (let j = 0; j < n; j++) {
      if (end < 0 || table[m - 1]![j]! < table[m - 1]![end]!) {
        end = j;
      }
    }

    if (table[m - 1]![end]! < bestCost) {
      bestCost = table[m - 1]![end]!;
      const picks = new Array<number>(m);

      for (let e = m - 1, j = end; e >= 0; j = from[e]![j]!, e--) {
        picks[targetOrder[e]!.i] = slots[j]!.v;
      }

      best = picks;
    }
  }

  return best;
}
