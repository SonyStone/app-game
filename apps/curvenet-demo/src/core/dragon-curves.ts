import { createCutMesh, type CutMesh, type Plane } from './cut-mesh';
import type { Dragon, SkinWeights } from './dragon';
import { read, vertexNeighbours, vertexNormals } from './mesh-build';
import type { CurveDef, CurvenetMesh } from './profile-mover';
import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from './vec3';

/** A knot of the dragon's curvenet. */
export type DragonKnot = {
  vertex: number;
  softness: number;
  /** Whether the belly control pushes it out. */
  belly: boolean;
  /** Rest surface normal. */
  outward: Vec3;
};

/** The dragon's curvenet, cut into its body mesh. */
export type DragonCurvenet = {
  /** The cut body mesh with its curves; vertices below `originalCount` are the body's own. */
  net: CurvenetMesh;
  knots: DragonKnot[];
  /** Skinning weights of every vertex of the cut mesh. */
  skin: SkinWeights;
  /** Rest normals of every vertex of the cut mesh. */
  normals: Vec3[];
  originalCount: number;
  /** Name of each curve, in the order of `net.curves`. */
  names: string[];
};

/**
 * Lays the dragon's curvenet the way the paper's characters have one (its
 * Fig. 2): rings around the torso, neck, snout, tail, arms and legs; lines
 * along them (down the middle of the belly and back, along the sides, along
 * each limb and the tail); and an oval around the belly. Every curve is a
 * plane slice of the body, cut into the mesh (the paper's cut-cell mesh), so
 * rings close all the way round, lines run straight, and where two curves
 * cross they share a vertex. Knots sit only there and at the ends of lines.
 *
 * Lines are cut after the rings they run between and stop at the first and
 * last of them. `strokes` are curves the viewer drew, laid along the cut
 * mesh's edges nearest each stroke.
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
  const inParts =
    (...parts: string[]) =>
    (tri: number[]) =>
      tri.every((v) => parts.includes(partOf(v)) && !rigid.has(v));
  const bone = (name: string) => dragon.bindPose.t[dragon.bones.indexOf(name)]!;
  const names: string[] = [];
  const curves: { vertices: number[]; closed: boolean; name: string }[] = [];
  const store = (name: string, vertices: number[], closed: boolean) => {
    if (vertices.length >= 3) {
      const curve = mesh.keep({ vertices, closed });
      curves.push(Object.assign(curve, { name }));
    }
  };

  /** Cuts a plane and keeps the slice through the surface point a ray from `from` along `towards` reaches. */
  const slice = (plane: Plane, region: (tri: number[]) => boolean, from: Vec3, towards: Vec3) => {
    const segments = mesh.cut(plane, region, SNAP);
    const hit = mesh.castRay(from, normalize(towards));

    if (!hit || segments.size === 0) {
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

  /** Rings across a chain of joints, then lines along it that run from its first ring to its last. */
  const limb = (
    name: string,
    chain: Vec3[],
    rings: number[],
    lineDirections: Vec3[],
    region: (tri: number[]) => boolean,
    ringRegion: (tri: number[]) => boolean = region
  ) => {
    const ringVertices = new Set<number>();

    rings.forEach((t, i) => {
      const { center, axis } = chainFrame(chain, t);
      const d = lineDirections[0]!;
      const towards = sub(d, scale(axis, dot(d, axis)));
      const ring = slice({ normal: axis, offset: dot(axis, center) }, ringRegion, center, towards);

      if (ring) {
        store(`${name}: кольцо ${i + 1}`, ring.vertices, ring.closed);
        ring.vertices.forEach((v) => ringVertices.add(v));
      }
    });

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
          return dot(sub(p, middle.center), across) > 0 && dot(sub(p, first.center), first.axis) > -LINE_OVERSHOOT && dot(sub(p, last.center), last.axis) < LINE_OVERSHOOT;
        });
      const line = slice({ normal, offset: dot(normal, middle.center) }, along, middle.center, across);

      if (line) {
        store(`${name}: линия`, between(line.vertices, (v) => ringVertices.has(v)), false);
      }
    }
  };

  // Torso: horizontal rings round a vertical line through the body, then
  // lines down it, then the belly oval across both.
  const torsoAxis: Vec3[] = [
    [0, 0.25, -0.2],
    [0, 1.75, -0.2]
  ];
  const torso = inParts('torso');
  // Rings go all the way round, over where the limbs and tail join.
  const aroundTorso = inParts('torso', 'head', 'tail', 'legL', 'legR', 'armL', 'armR');
  limb(
    'туловище',
    torsoAxis,
    TORSO_RINGS.map((y) => (y - 0.25) / 1.5),
    TORSO_LINES.map((a): Vec3 => [Math.sin((a * Math.PI) / 180), 0, Math.cos((a * Math.PI) / 180)]),
    torso,
    aroundTorso
  );
  const oval = slice({ normal: [0, 0, 1], offset: BELLY_OVAL_Z }, torso, [0.45, 0.95, -0.2], [0, 0, 1]);

  if (oval) {
    store('овал пуза', oval.vertices, oval.closed);
  }

  limb('шея и морда', [bone('spine_3_L_1'), bone('head_1_C_1'), bone('mouthtiptop_1_C_1'), bone('nostril_1_L_1')], [0.2, 0.45, 0.65, 0.85], [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0]], inParts('head', 'torso'));
  limb('хвост', [bone('tail_1_C_1'), bone('tail_2_C_1'), bone('tail_3_C_1')], [0.1, 0.35, 0.6, 0.85], [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0]], inParts('tail'));

  for (const side of ['L', 'R'] as const) {
    const out: Vec3 = side === 'L' ? [1, 0, 0] : [-1, 0, 0];
    limb(`нога ${side}`, [bone(`leg_1_${side}_1`), bone(`leg_2_${side}_1`), bone(`leg_3_${side}_1`)], [0.25, 0.5, 0.75], [[0, 0, 1], [0, 0, -1], out, scale(out, -1)], inParts(`leg${side}`));
    limb(`рука ${side}`, [bone(`arm_1_${side}_1`), bone(`arm_2_${side}_1`), bone(`arm_3_${side}_1`), bone(`arm_4_${side}_1`)], [0.45, 0.65, 0.85], [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], inParts(`arm${side}`));
  }

  // Drawn strokes: the cheapest edge path near each, over the cut mesh.
  const cutMesh = { positions: Float64Array.from(mesh.positions), triangles: Uint32Array.from(mesh.triangles) };
  const neighbours = vertexNeighbours(cutMesh);

  for (const stroke of strokes) {
    const path = strokePath(mesh, neighbours, stroke, (v) => v >= originalCount || !rigid.has(v));

    if (path.length >= 3) {
      curves.push({ vertices: path, closed: false, name: 'нарисованная' });
    }
  }

  // Knots: where curves meet, and at the ends of lines.
  const uses = new Map<number, number>();
  curves.forEach((c) => new Set(c.vertices).forEach((v) => uses.set(v, (uses.get(v) ?? 0) + 1)));
  const normals = vertexNormals(cutMesh);
  const knotVertices: number[] = [];
  const knots: DragonKnot[] = [];
  const knotOf = new Map<number, number>();
  const knotAt = (v: number, name: string) => {
    let id = knotOf.get(v);

    if (id === undefined) {
      id = knotVertices.length;
      knotVertices.push(v);
      knotOf.set(v, id);
      const p = mesh.at(v);
      const n = normals[v]!;
      const part = partOf(v);
      const belly = part === 'torso' && n[2] > 0.3 && p[1] > 0.3 && p[1] < 1.5;
      knots.push({ vertex: v, outward: n, belly, softness: softness(part, n, name) });
    }

    return id;
  };

  const defs: CurveDef[] = curves.map((curve) => {
    const vs = curve.vertices;
    const isKnot = vs.map((v, i) => (uses.get(v) ?? 0) > 1 || (!curve.closed && (i === 0 || i === vs.length - 1)));

    // A closed curve needs three knots for its spline to go round.
    for (let i = 0; curve.closed && isKnot.filter(Boolean).length < 3 && i < 3; i++) {
      isKnot[Math.floor((i * vs.length) / 3)] = true;
    }

    const start = curve.closed ? isKnot.indexOf(true) : 0;
    const order = vs.map((_, i) => (curve.closed ? (i + start) % vs.length : i));
    names.push(curve.name);
    return { closed: curve.closed, vertices: order.map((i) => vs[i]!), knots: order.filter((i) => isKnot[i]).map((i) => knotAt(vs[i]!, curve.name)) };
  });

  return {
    net: { positions: cutMesh.positions, triangles: cutMesh.triangles, knotVertices, curves: defs, pinned: dragon.rigid.filter((v) => !uses.has(v)) },
    knots,
    skin: { bones: Uint8Array.from(bones), weights: Float32Array.from(weights) },
    normals,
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

  // A plain Dijkstra over a linear scan is fast enough for one stroke.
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

function softness(part: string, normal: Vec3, name: string) {
  if (name === 'овал пуза') {
    return 0.95;
  }

  switch (part) {
    case 'torso':
      return 0.35 + 0.55 * Math.max(normal[2], 0);
    case 'tail':
      return 0.5;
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

/** Heights of the torso rings, in metres. */
const TORSO_RINGS = [0.45, 0.75, 1.05, 1.3, 1.5];

/** Directions of the torso lines around the vertical, in degrees from the front. */
const TORSO_LINES = [0, 55, 110, 160, 200, 250, 305];

/** Depth of the plane whose slice of the belly is its oval. */
const BELLY_OVAL_Z = 0.8;

/** Vertices this close to a cutting plane count as on it, in metres. */
const SNAP = 0.008;

/** How far from a seed ray's hit a slice may start, in metres. */
const SEED_REACH = 0.12;

/** How far past its first and last ring a line is cut before being trimmed back to them. */
const LINE_OVERSHOOT = 0.06;
