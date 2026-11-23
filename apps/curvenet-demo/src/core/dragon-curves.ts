import type { EdgeLoops } from './curvenet-builder';
import type { Dragon } from './dragon';
import { read, vertexNeighbours, vertexNormals } from './mesh-build';
import type { CurveDef, CurvenetMesh } from './profile-mover';
import { dot, length, normalize, sub, type Vec3 } from './vec3';

/** A curve on the dragon's body, along mesh edges. */
export type DesignCurve = {
  name: string;
  vertices: number[];
  closed: boolean;
  /** How much its knots wobble, 0 to 1. */
  softness: number;
  /** Whether the belly control pushes its knots out. */
  belly?: boolean;
  /** Drawn by the viewer rather than part of the starting set. */
  drawn?: boolean;
};

/** A knot of the dragon's curvenet. */
export type DragonKnot = {
  vertex: number;
  /** Index into the curves of the first curve through it. */
  curve: number;
  softness: number;
  belly: boolean;
  /** Rest surface normal. */
  outward: Vec3;
};

/**
 * The starting curves: a few lines an artist would draw on this character,
 * each one of its edge loops. Two bands across the belly and one down its
 * middle, the neck, two lines down the back either side of the spikes, and
 * the top of the tail. Each is found as the loop through the point where a
 * ray from inside the body leaves it, heading the way the line should run.
 */
export function anatomicalCurves(dragon: Dragon, loops: EdgeLoops): DesignCurve[] {
  const rigid = new Set(dragon.rigid);
  const free = (v: number) => !rigid.has(v);

  const specs: { name: string; from: Vec3; towards: Vec3; heading: Vec3; reach: number; softness: number; belly?: boolean; mirror?: boolean }[] = [
    { name: 'пузо', from: [0, 0.8, -0.2], towards: [0, 0, 1], heading: [1, 0, 0], reach: 0.95, softness: 0.95, belly: true },
    { name: 'грудь', from: [0, 1.3, -0.2], towards: [0, 0, 1], heading: [1, 0, 0], reach: 0.85, softness: 0.7, belly: true },
    { name: 'край пуза', mirror: true, from: [0.4, 0.9, -0.2], towards: [0, 0, 1], heading: [0, 1, 0], reach: 0.7, softness: 0.8, belly: true },
    { name: 'шея', from: [0, 1.85, 0.3], towards: [0, 0, 1], heading: [1, 0, 0], reach: 1.4, softness: 0.4 },
    { name: 'спина', from: [0.3, 1.3, -0.2], towards: [0, 0, -1], heading: [0, 1, 0], reach: 0.8, softness: 0.4, mirror: true },
    { name: 'хвост', from: [0, 0.45, -1.4], towards: [0, 1, 0], heading: [0, 0, 1], reach: 1.2, softness: 0.55 }
  ];

  // Curves may cross at a vertex but never share an edge.
  const edges = new Set<string>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

  const add = (name: string, vs: number[], closed: boolean, spec: (typeof specs)[number]): DesignCurve[] => {
    const own = vs.map((v, i) => edgeKey(v, vs[(i + 1) % vs.length]!)).slice(0, closed ? vs.length : vs.length - 1);

    if (vs.length < 3 || vs.some((v) => v < 0) || own.some((e) => edges.has(e))) {
      return [];
    }

    own.forEach((e) => edges.add(e));
    return [{ name, vertices: vs, closed, softness: spec.softness, belly: spec.belly }];
  };
  const mirror = mirrorMap(dragon);

  // Symmetric lines are found on the right and mirrored, so both sides match.
  return specs.flatMap((spec) => {
    const start = surfaceVertex(dragon, spec.from, spec.towards, free);

    if (start < 0) {
      return [];
    }

    const loop = loops.loopThrough(start, spec.heading, spec.reach, free);
    const right = add(spec.mirror ? `${spec.name} справа` : spec.name, loop.vertices, loop.closed, spec);
    const left = spec.mirror && right.length > 0 ? add(`${spec.name} слева`, loop.vertices.map((v) => mirror[v]!), loop.closed, spec) : [];
    return [...right, ...left];
  });
}

/**
 * Turns design curves into a curvenet for the Profile Mover: knots at curve
 * ends, where curves meet, and about every `KNOT_SPACING` along them. Body
 * vertices farther than `REACH` from every curve are pinned at rest, so
 * pulling a curve changes the body only around it.
 */
export function curvenetOf(dragon: Dragon, curves: DesignCurve[]): { net: CurvenetMesh; knots: DragonKnot[] } {
  const positions = dragon.body.positions;
  const count = positions.length / 3;
  const normals = vertexNormals(dragon.body);
  const uses = new Map<number, number>();
  curves.forEach((c) => c.vertices.forEach((v) => uses.set(v, (uses.get(v) ?? 0) + 1)));

  const knotVertices: number[] = [];
  const knots: DragonKnot[] = [];
  const knotOf = new Map<number, number>();
  const knotAt = (v: number, curve: number) => {
    let id = knotOf.get(v);

    if (id === undefined) {
      id = knotVertices.length;
      knotVertices.push(v);
      knotOf.set(v, id);
      const c = curves[curve]!;
      knots.push({ vertex: v, curve, softness: c.softness, belly: c.belly ?? false, outward: normals[v]! });
    }

    return id;
  };

  const defs: CurveDef[] = curves.map((curve, c) => {
    const vs = curve.vertices;
    const isKnot = vs.map((v, i) => (uses.get(v) ?? 0) > 1 || (!curve.closed && (i === 0 || i === vs.length - 1)));
    let arc = 0;

    // A knot about every KNOT_SPACING, counted from the last one.
    for (let i = 1; i < vs.length; i++) {
      arc += length(sub(read(positions, vs[i]!), read(positions, vs[i - 1]!)));

      if (isKnot[i]) {
        arc = 0;
      } else if (arc >= KNOT_SPACING && (curve.closed || i < vs.length - 2)) {
        isKnot[i] = true;
        arc = 0;
      }
    }

    if (curve.closed) {
      for (let i = 0; isKnot.filter(Boolean).length < 3 && i < 3; i++) {
        isKnot[Math.floor((i * vs.length) / 3)] = true;
      }
    }

    const start = curve.closed ? isKnot.indexOf(true) : 0;
    const order = curve.closed ? vs.map((_, i) => (i + start) % vs.length) : vs.map((_, i) => i);
    return {
      closed: curve.closed,
      vertices: order.map((i) => vs[i]!),
      knots: order.filter((i) => isKnot[i]).map((i) => knotAt(vs[i]!, c))
    };
  });

  // Pin what is out of reach of every curve, and the rigid parts.
  const distance = new Float64Array(count).fill(Infinity);
  const queue = curves.flatMap((c) => c.vertices);
  queue.forEach((v) => {
    distance[v] = 0;
  });
  const neighbours = vertexNeighbours(dragon.body);

  // Breadth-first relaxation is enough here: the reach is short and edges are similar.
  for (let head = 0; head < queue.length; head++) {
    const v = queue[head]!;

    for (const u of neighbours[v]!) {
      const d = distance[v]! + length(sub(read(positions, u), read(positions, v)));

      if (d < distance[u]! && d <= REACH) {
        distance[u] = d;
        queue.push(u);
      }
    }
  }

  const onCurve = new Set(curves.flatMap((c) => c.vertices));
  const rigid = new Set(dragon.rigid);
  const pinned = [...Array(count).keys()].filter((v) => !onCurve.has(v) && (rigid.has(v) || distance[v]! > REACH));

  return { net: { positions, triangles: dragon.body.triangles, knotVertices, curves: defs, pinned }, knots };
}

/** The body vertex mirrored across x = 0, or −1 when the mesh has none there. */
function mirrorMap(dragon: Dragon) {
  const p = dragon.body.positions;
  const key = (x: number, y: number, z: number) => `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
  const byPosition = new Map<string, number>();

  for (let v = 0; v < p.length / 3; v++) {
    byPosition.set(key(p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!), v);
  }

  return Int32Array.from({ length: p.length / 3 }, (_, v) => byPosition.get(key(-p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!)) ?? -1);
}

/**
 * The body vertex where a ray from `from` along `towards` leaves the body:
 * among vertices close to the ray, the one farthest along it.
 */
function surfaceVertex(dragon: Dragon, from: Vec3, towards: Vec3, allowed: (v: number) => boolean) {
  const d = normalize(towards);
  let best = -1;
  let bestAlong = -Infinity;

  for (let v = 0; v < dragon.body.positions.length / 3; v++) {
    const offset = sub(read(dragon.body.positions, v), from);
    const along = dot(offset, d);
    const across = length(sub(offset, [d[0] * along, d[1] * along, d[2] * along]));

    if (along > 0 && across < RAY_RADIUS && along > bestAlong && allowed(v)) {
      bestAlong = along;
      best = v;
    }
  }

  return best;
}

/** About how far apart knots are along a curve, in metres. */
const KNOT_SPACING = 0.22;

/** How far from its curves a pulled curve still moves the body, in metres. */
const REACH = 0.45;

/** How close to a seed ray a vertex must be to count as on it, in metres. */
const RAY_RADIUS = 0.06;
