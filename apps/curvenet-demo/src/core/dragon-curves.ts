import { createCutMesh, type CutMesh, type Plane } from './cut-mesh';
import type { Dragon, SkinWeights } from './dragon';
import { reorderCuthillMcKee, vertexNeighbours, vertexNormals } from './mesh-build';
import type { CurveDef, CurvenetMesh } from './profile-mover';
import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from './vec3';

/** A knot of the dragon's curvenet. */
export type DragonKnot = {
  /** Vertex index in `net.positions` (after Cuthill-McKee reordering). */
  vertex: number;
  softness: number;
  /** Whether the belly control pushes it out. */
  belly: boolean;
  /** Rest surface normal. */
  outward: Vec3;
};

/** The dragon's curvenet, cut into its body mesh and reordered for fast solves. */
export type DragonCurvenet = {
  /** The cut body mesh with its curves, reordered by reverse Cuthill–McKee. */
  net: CurvenetMesh;
  knots: DragonKnot[];
  /** Skinning weights of every vertex of `net.positions`. */
  skin: SkinWeights;
  /** Rest normals of every vertex of `net.positions`. */
  normals: Vec3[];
  /** For each original `dragon.body` vertex `0..originalCount-1`, its index in `net.positions`. */
  bodyVertexInCut: Int32Array;
  originalCount: number;
  /** Name of each curve, in the order of `net.curves`. */
  names: string[];
};

/**
 * Lays a clean, sparse, symmetric Pixar-style anatomical curvenet on the
 * dragon (after de Goes et al. 2022, Fig. 1–2):
 *
 * - 5 torso rings fanning along the curved spine from pelvis through belly,
 *   chest, upper back/shoulders, and neck, staying strictly on the torso
 *   instead of stair-stepping across arms or thighs;
 * - 6 symmetric longitudinal lines down the torso: exact front centerline
 *   (throat → chest → belly), exact back centerline (neck → upper back →
 *   spine), two belly-contour lines framing the belly, and two back-flank
 *   lines;
 * - clean 2–3 ring cages with 4 longitudinal lines on the snout, tail, arms
 *   and legs, with knots placed strictly at curve intersections (and at the
 *   ends of user-drawn curves).
 *
 * After all cuts, the mesh is renumbered with reverse Cuthill–McKee so the
 * Cholesky envelope stays narrow (~3–5 ms per solve).
 */
export function buildDragonCurvenet(dragon: Dragon, strokes: Vec3[][] = []): DragonCurvenet {
  const originalCount = dragon.body.positions.length / 3;
  const bones: number[] = [];
  const weights: number[] = [];

  for (let b = 0; b < originalCount; b++) {
    const w = dragon.bodyToWelded[b]!;

    for (let k = 0; k < 4; k++) {
      bones.push(dragon.skin.bones[w * 4 + k]!);
      weights.push(dragon.skin.weights[w * 4 + k]!);
    }
  }

  const mesh = createCutMesh(dragon.body.positions, dragon.body.triangles, (a, b, t) => {
    const blend = new Map<number, number>();

    for (let k = 0; k < 4; k++) {
      blend.set(bones[a * 4 + k]!, (blend.get(bones[a * 4 + k]!) ?? 0) + (1 - t) * weights[a * 4 + k]!);
      blend.set(bones[b * 4 + k]!, (blend.get(bones[b * 4 + k]!) ?? 0) + t * weights[b * 4 + k]!);
    }

    const top = [...blend].sort((x, y) => y[1] - x[1]).slice(0, 4);
    const total = top.reduce((s, [, w]) => s + w, 0) || 1;

    for (let k = 0; k < 4; k++) {
      bones.push(top[k]?.[0] ?? 0);
      weights.push((top[k]?.[1] ?? 0) / total);
    }
  });

  const rigid = new Set(dragon.rigid);
  const partOf = (v: number) => {
    let best = 0;

    for (let k = 1; k < 4; k++) {
      if (weights[v * 4 + k]! > weights[v * 4 + best]!) {
        best = k;
      }
    }

    return PART.find(([, pattern]) => pattern.test(dragon.bones[bones[v * 4 + best]!]!))?.[0] ?? 'other';
  };
  const isRigid = (v: number) => v < originalCount && rigid.has(v);
  const inParts =
    (...parts: string[]) =>
    (tri: number[]) =>
      tri.every((v) => parts.includes(partOf(v)) && !isRigid(v));
  const bone = (name: string) => dragon.bindPose.t[dragon.bones.indexOf(name)]!;
  const curves: { vertices: number[]; closed: boolean; name: string }[] = [];
  const store = (name: string, vertices: number[], closed: boolean) => {
    if (vertices.length >= 3) {
      const curve = mesh.keep({ vertices, closed });
      curves.push(Object.assign(curve, { name }));
    }
  };

  /** Cuts a plane and keeps the slice nearest a ray hit from `from` along `towards` projected into the plane. */
  const slice = (plane: Plane, region: (tri: number[]) => boolean, from: Vec3, towards: Vec3) => {
    const segments = mesh.cut(plane, region, SNAP);
    const inPlane = sub(towards, scale(plane.normal, dot(towards, plane.normal)));

    if (length(inPlane) < 1e-6 || segments.size === 0) {
      return null;
    }

    const hit = mesh.castRay(from, normalize(inPlane));

    if (!hit) {
      return null;
    }

    let start = -1;
    let best = Infinity;

    for (const v of segments.keys()) {
      const d = length(sub(mesh.at(v), hit));

      if (d < best) {
        best = d;
        start = v;
      }
    }

    return best < SEED_REACH ? mesh.trace(segments, start) : null;
  };

  /** Rings across a chain of joints, then longitudinal lines trimmed strictly between the first and last ring. */
  const limb = (
    name: string,
    chain: Vec3[],
    rings: number[],
    lineDirections: Vec3[],
    region: (tri: number[]) => boolean,
    ringRegion: (tri: number[]) => boolean = region
  ) => {
    const keptRings: { vertices: number[]; closed: boolean }[] = [];

    rings.forEach((t, i) => {
      const { center, axis } = chainFrame(chain, t);
      const d = lineDirections[0]!;
      const towards = sub(d, scale(axis, dot(d, axis)));
      const ring = slice({ normal: axis, offset: dot(axis, center) }, ringRegion, center, towards);

      if (ring && ring.closed) {
        const stored = mesh.keep({ vertices: ring.vertices, closed: true });
        curves.push(Object.assign(stored, { name: `${name}: кольцо ${i + 1}` }));
        keptRings.push(stored);
      }
    });

    if (keptRings.length < 2) {
      return;
    }

    const onRing = (v: number) => keptRings.some((r) => r.vertices.includes(v));
    const middle = chainFrame(chain, (rings[0]! + rings[rings.length - 1]!) / 2);
    const first = chainFrame(chain, rings[0]!);
    const last = chainFrame(chain, rings[rings.length - 1]!);

    for (const direction of lineDirections) {
      const across = normalize(sub(direction, scale(middle.axis, dot(direction, middle.axis))));
      const normal = normalize(cross(middle.axis, across));
      const along = (tri: number[]) =>
        region(tri) &&
        tri.every((v) => {
          const p = mesh.at(v);
          return (
            dot(sub(p, middle.center), across) > 0 &&
            dot(sub(p, first.center), first.axis) > -LINE_OVERSHOOT &&
            dot(sub(p, last.center), last.axis) < LINE_OVERSHOOT
          );
        });
      const line = slice({ normal, offset: dot(normal, middle.center) }, along, middle.center, across);

      if (line) {
        const trimmed = between(line.vertices, onRing);

        if (trimmed.length >= 3 && onRing(trimmed[0]!) && onRing(trimmed[trimmed.length - 1]!)) {
          store(`${name}: линия`, trimmed, false);
        }
      }
    }
  };

  // --- 1. Torso & upper back/neck: 5 curved-spine rings + 6 symmetric longitudinal lines ---
  const allNonRigid = (tri: number[]) => tri.every((v) => !isRigid(v));
  const torsoRings: { vertices: number[]; closed: boolean }[] = [];

  TORSO_RINGS.forEach((spec, i) => {
    const n = normalize(spec.normal);
    const ring = slice({ normal: n, offset: dot(n, spec.center) }, allNonRigid, spec.center, spec.seed);

    if (ring && ring.closed) {
      const stored = mesh.keep({ vertices: ring.vertices, closed: true });
      curves.push(Object.assign(stored, { name: `туловище: кольцо ${i + 1}` }));
      torsoRings.push(stored);
    }
  });

  const onTorsoRing = (v: number) => torsoRings.some((r) => r.vertices.includes(v));

  // Longitudinal torso lines: exact front centerline (0°), exact back centerline
  // (180°), two belly-contour lines (±55°), and two side/flank lines (±120°).
  // All six run cleanly between the bottom and top torso rings they cross.
  const torsoLineAxis: Vec3 = [0, 1, 0];
  const torsoLineCenter: Vec3 = [0, 1.2, 0.05];
  const torsoLineRegion = (tri: number[]) =>
    tri.every((v) => {
      if (isRigid(v)) return false;
      const p = mesh.at(v);
      return Math.abs(p[0]) < 1.06 && p[1] > 0.3 && p[1] < 2.48 && p[2] > -1.4 && p[2] < 1.3;
    });

  for (const angleDeg of TORSO_LINES) {
    const rad = (angleDeg * Math.PI) / 180;
    const across: Vec3 = [Math.sin(rad), 0, Math.cos(rad)];
    const normal = normalize(cross(torsoLineAxis, across));
    const halfSpace = (tri: number[]) =>
      torsoLineRegion(tri) && tri.every((v) => dot(sub(mesh.at(v), torsoLineCenter), across) > -0.05);
    const line = slice({ normal, offset: dot(normal, torsoLineCenter) }, halfSpace, torsoLineCenter, across);

    if (line) {
      const trimmed = between(line.vertices, onTorsoRing);

      if (trimmed.length >= 3 && onTorsoRing(trimmed[0]!) && onTorsoRing(trimmed[trimmed.length - 1]!)) {
        const label =
          angleDeg === 0 ? 'туловище: центр спереди' : angleDeg === 180 ? 'туловище: центр сзади' : `туловище: линия ${angleDeg}°`;
        store(label, trimmed, false);
      }
    }
  }

  // --- 2. Snout (2 rings + 4 lines) ---
  limb(
    'морда',
    [bone('head_1_C_1'), bone('mouthmidtop_1_C_1'), bone('mouthtiptop_1_C_1')],
    [0.38, 0.88],
    [
      [0, 1, 0],
      [0, -1, 0],
      [1, 0, 0],
      [-1, 0, 0]
    ],
    inParts('head')
  );

  // --- 3. Tail (3 rings + 4 lines) ---
  limb(
    'хвост',
    [bone('tail_1_C_1'), bone('tail_2_C_1'), bone('tail_3_C_1')],
    [0.14, 0.5, 0.84],
    [
      [0, 1, 0],
      [0, -1, 0],
      [1, 0, 0],
      [-1, 0, 0]
    ],
    inParts('tail', 'torso')
  );

  // --- 4. Arms and legs (symmetric 2 rings + 4 lines each, no knee/wrist clutter) ---
  for (const side of ['L', 'R'] as const) {
    const out: Vec3 = side === 'L' ? [1, 0, 0] : [-1, 0, 0];
    limb(
      `нога ${side}`,
      [bone(`leg_1_${side}_1`), bone(`leg_2_${side}_1`), bone(`leg_3_${side}_1`)],
      [0.36, 0.74],
      [
        [0, 0, 1],
        [0, 0, -1],
        out,
        scale(out, -1)
      ],
      inParts(`leg${side}`, 'torso'),
      inParts(`leg${side}`)
    );
    limb(
      `рука ${side}`,
      [bone(`arm_2_${side}_1`), bone(`arm_3_${side}_1`), bone(`arm_4_${side}_1`)],
      [0.18, 0.72],
      [
        [0, 1, 0],
        [0, -1, 0],
        [0, 0, 1],
        [0, 0, -1]
      ],
      inParts(`arm${side}`)
    );
  }

  // --- 5. User-drawn strokes along edges of the cut mesh ---
  const rawCutMesh = { positions: Float64Array.from(mesh.positions), triangles: Uint32Array.from(mesh.triangles) };
  const neighbours = vertexNeighbours(rawCutMesh);

  for (const stroke of strokes) {
    const path = strokePath(mesh, neighbours, stroke, (v) => !isRigid(v));

    if (path.length >= 3) {
      curves.push({ vertices: path, closed: false, name: 'нарисованная' });
    }
  }

  // --- 6. Reverse Cuthill–McKee reordering of the cut mesh for fast Cholesky solves ---
  const reordered = reorderCuthillMcKee(rawCutMesh);
  const newIndexOf = new Int32Array(reordered.order.length);
  reordered.order.forEach((oldIdx, newIdx) => {
    newIndexOf[oldIdx] = newIdx;
  });

  const bodyVertexInCut = new Int32Array(originalCount);

  for (let b = 0; b < originalCount; b++) {
    bodyVertexInCut[b] = newIndexOf[b]!;
  }

  const reorderedBones = new Uint8Array(reordered.order.length * 4);
  const reorderedWeights = new Float32Array(reordered.order.length * 4);

  reordered.order.forEach((oldIdx, newIdx) => {
    for (let k = 0; k < 4; k++) {
      reorderedBones[newIdx * 4 + k] = bones[oldIdx * 4 + k]!;
      reorderedWeights[newIdx * 4 + k] = weights[oldIdx * 4 + k]!;
    }
  });

  const remappedCurves = curves.map((c) => ({
    ...c,
    vertices: c.vertices.map((v) => newIndexOf[v]!)
  }));

  // --- 7. Place knots strictly at curve intersections (and ends of open/drawn curves) ---
  const uses = new Map<number, number>();
  remappedCurves.forEach((c) => new Set(c.vertices).forEach((v) => uses.set(v, (uses.get(v) ?? 0) + 1)));

  const normals = vertexNormals({ positions: reordered.positions, triangles: reordered.triangles });
  const partOfReordered = (v: number) => {
    let best = 0;

    for (let k = 1; k < 4; k++) {
      if (reorderedWeights[v * 4 + k]! > reorderedWeights[v * 4 + best]!) {
        best = k;
      }
    }

    return PART.find(([, pattern]) => pattern.test(dragon.bones[reorderedBones[v * 4 + best]!]!))?.[0] ?? 'other';
  };

  const knotVertices: number[] = [];
  const knots: DragonKnot[] = [];
  const knotOf = new Map<number, number>();
  const knotAt = (v: number) => {
    let id = knotOf.get(v);

    if (id === undefined) {
      id = knotVertices.length;
      knotVertices.push(v);
      knotOf.set(v, id);
      const p: Vec3 = [reordered.positions[v * 3]!, reordered.positions[v * 3 + 1]!, reordered.positions[v * 3 + 2]!];
      const n = normals[v]!;
      const part = partOfReordered(v);
      const belly = part === 'torso' && n[2] > 0.25 && p[1] > 0.3 && p[1] < 1.55;
      knots.push({ vertex: v, outward: n, belly, softness: softness(part, n) });
    }

    return id;
  };

  const names: string[] = [];
  const defs: CurveDef[] = remappedCurves.map((curve) => {
    const vs = curve.vertices;
    const isKnot = vs.map((v, i) => (uses.get(v) ?? 0) > 1 || (!curve.closed && (i === 0 || i === vs.length - 1)));

    // A closed curve needs at least three knots for its Catmull–Rom spline to close smoothly.
    for (let i = 0; curve.closed && isKnot.filter(Boolean).length < 3 && i < 3; i++) {
      isKnot[Math.floor((i * vs.length) / 3)] = true;
    }

    const start = curve.closed ? isKnot.indexOf(true) : 0;
    const order = vs.map((_, i) => (curve.closed ? (i + start) % vs.length : i));
    names.push(curve.name);
    return {
      closed: curve.closed,
      vertices: order.map((i) => vs[i]!),
      knots: order.filter((i) => isKnot[i]).map((i) => knotAt(vs[i]!))
    };
  });

  const pinned = dragon.rigid.map((b) => newIndexOf[b]!).filter((v) => !uses.has(v));

  return {
    net: {
      positions: reordered.positions,
      triangles: reordered.triangles,
      knotVertices,
      curves: defs,
      pinned
    },
    knots,
    skin: { bones: reorderedBones, weights: reorderedWeights },
    normals,
    bodyVertexInCut,
    originalCount,
    names
  };
}

/** The part of `vertices` from its first vertex `stop` accepts to its last, or all of it when fewer than two are. */
function between(vertices: number[], stop: (v: number) => boolean) {
  const first = vertices.findIndex(stop);
  const last = vertices.length - 1 - [...vertices].reverse().findIndex(stop);
  return first >= 0 && last > first ? vertices.slice(first, last + 1) : vertices;
}

/** Point and tangent at arc-length fraction `t` along a polyline. */
function chainFrame(points: Vec3[], t: number) {
  const lengths = points.slice(1).map((p, i) => length(sub(p, points[i]!)));
  let s = t * lengths.reduce((a, b) => a + b, 0);

  for (let i = 0; i < lengths.length; i++) {
    if (s <= lengths[i]! || i === lengths.length - 1) {
      const axis = normalize(sub(points[i + 1]!, points[i]!));
      return { center: add(points[i]!, scale(axis, s)), axis };
    }

    s -= lengths[i]!;
  }

  throw new Error('A chain needs at least two points');
}

/** Cheapest path over mesh edges from the vertex nearest a stroke's start to the one nearest its end, kept close to the stroke. */
function strokePath(mesh: CutMesh, neighbours: number[][], stroke: Vec3[], allowed: (v: number) => boolean) {
  const nearest = (p: Vec3) => {
    let best = -1;
    let bestDistance = Infinity;

    for (let v = 0; v < neighbours.length; v++) {
      const d = length(sub(mesh.at(v), p));

      if (d < bestDistance && allowed(v)) {
        bestDistance = d;
        best = v;
      }
    }

    return best;
  };
  const off = (v: number) => {
    const p = mesh.at(v);
    let best = Infinity;

    for (let i = 0; i + 1 < stroke.length; i++) {
      const a = stroke[i]!;
      const d = sub(stroke[i + 1]!, a);
      const u = Math.min(Math.max(dot(sub(p, a), d) / Math.max(dot(d, d), 1e-12), 0), 1);
      best = Math.min(best, length(sub(p, add(a, scale(d, u)))));
    }

    return best;
  };
  const from = nearest(stroke[0]!);
  const to = nearest(stroke[stroke.length - 1]!);
  const cost = new Float64Array(neighbours.length).fill(Infinity);
  const previous = new Int32Array(neighbours.length).fill(-1);
  const open = new Set([from]);
  cost[from] = 0;

  while (open.size > 0) {
    let v = -1;

    for (const u of open) {
      if (v < 0 || cost[u]! < cost[v]!) {
        v = u;
      }
    }

    open.delete(v);

    if (v === to) {
      break;
    }

    for (const u of neighbours[v]!) {
      if (!allowed(u)) {
        continue;
      }

      const c = cost[v]! + length(sub(mesh.at(u), mesh.at(v))) * (1 + 60 * (off(u) + off(v)));

      if (c < cost[u]!) {
        cost[u] = c;
        previous[u] = v;
        open.add(u);
      }
    }
  }

  if (from === to || !Number.isFinite(cost[to]!)) {
    return [];
  }

  const path = [to];

  while (path[path.length - 1] !== from) {
    path.push(previous[path[path.length - 1]!]!);
  }

  return path.reverse();
}

function softness(part: string, normal: Vec3) {
  switch (part) {
    case 'torso':
      return 0.35 + 0.6 * Math.max(normal[2], 0);
    case 'tail':
      return 0.55;
    case 'armL':
    case 'armR':
    case 'legL':
    case 'legR':
      return 0.25;
    default:
      return 0.15;
  }
}

/** Body parts by the bone that moves a vertex most. */
const PART: [string, RegExp][] = [
  ['torso', /^(spine|belly)/],
  ['head', /^(head|jaw|tongue|mouth|brow|nostril|eye)/],
  ['tail', /^tail/],
  ['legL', /^(leg_\d|heel_1)_L_/],
  ['legR', /^(leg_\d|heel_1)_R_/],
  ['armL', /^(arm|finger)_\d_L_/],
  ['armR', /^(arm|finger)_\d_R_/]
];

/**
 * Five anatomical rings fanning smoothly along the dragon's curved spine:
 * pelvis → mid-belly → chest (under arms) → upper back / shoulders → neck.
 */
const TORSO_RINGS: { center: Vec3; normal: Vec3; seed: Vec3 }[] = [
  { center: [0, 0.62, -0.2], normal: [0, 0.96, 0.28], seed: [0, 0, 1] },
  { center: [0, 1.0, -0.05], normal: [0, 0.96, 0.28], seed: [0, 0, 1] },
  { center: [0, 1.42, 0.08], normal: [0, 0.93, 0.37], seed: [0, 0, 1] },
  { center: [0, 1.84, 0.18], normal: [0, 0.85, 0.53], seed: [0, 0, 1] },
  { center: [0, 1.98, 0.48], normal: [0, 0.78, 0.63], seed: [0, 0, 1] }
];

/**
 * Six symmetric longitudinal lines around the torso: exact front centerline (0°),
 * belly contours (±55°), back flanks (±120°), and exact back centerline (180°).
 */
const TORSO_LINES = [0, 55, 120, 180, 240, 305];

/** Vertices this close to a cutting plane count as on it, in metres. */
const SNAP = 0.008;

/** How far from a seed ray's hit a slice may start, in metres. */
const SEED_REACH = 0.16;

/** How far past its first and last ring a line is cut before being trimmed back to them. */
const LINE_OVERSHOOT = 0.1;
