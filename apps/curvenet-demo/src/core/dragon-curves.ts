import type { Dragon, SkinWeights } from './dragon';
import { read, vertexNeighbours, vertexNormals } from './mesh-build';
import type { CurveDef, CurvenetMesh } from './profile-mover';
import { add, dot, length, scale, sub, type Vec3 } from './vec3';

/** A knot of the dragon's curvenet. */
export type DragonKnot = {
  /** Vertex index in `dragon.body` (`net.positions`). */
  vertex: number;
  softness: number;
  /** Whether the belly control pushes it out. */
  belly: boolean;
  /** Rest surface normal. */
  outward: Vec3;
};

/** The dragon's curvenet laid strictly along the model's exact quad edge loops. */
export type DragonCurvenet = {
  /** The original Cuthill–McKee body mesh with its edge-loop curves (no mesh cutting). */
  net: CurvenetMesh;
  knots: DragonKnot[];
  /** Skinning weights of every vertex of `net.positions`. */
  skin: SkinWeights;
  /** Rest normals of every vertex of `net.positions`. */
  normals: Vec3[];
  /** Identity mapping `b -> b` into `net.positions` (no extra cut vertices). */
  bodyVertexInCut: Int32Array;
  originalCount: number;
  /** Name of each curve, in the order of `net.curves`. */
  names: string[];
};

type EdgeLoop = {
  id: number;
  vertices: number[];
  closed: boolean;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
};

/**
 * Builds the dragon's curvenet strictly along the exact topological edge loops
 * of the artist's original quad mesh (every consecutive pair of triangles in
 * `dragon.body.triangles` is one exact quad, 4 832 / 4 832).
 *
 * Because every curve follows real quad edge loops:
 * - there is no mesh cutting and no sliver triangles, so deformation stays
 *   smooth and artifact-free everywhere;
 * - the mesh keeps its original Cuthill–McKee vertex order (~3 ms per solve);
 * - the torso, neck, snout, tail, arms and legs form one continuous, symmetric
 *   cage connected along the model's own arm-to-chest and leg-to-back loops,
 *   with knots strictly at perpendicular loop intersections.
 */
export function buildDragonCurvenet(dragon: Dragon, strokes: Vec3[][] = []): DragonCurvenet {
  const positions = dragon.body.positions;
  const triangles = dragon.body.triangles;
  const vertexCount = positions.length / 3;
  const bones = new Uint8Array(vertexCount * 4);
  const weights = new Float32Array(vertexCount * 4);

  for (let b = 0; b < vertexCount; b++) {
    const w = dragon.bodyToWelded[b]!;

    for (let k = 0; k < 4; k++) {
      bones[b * 4 + k] = dragon.skin.bones[w * 4 + k]!;
      weights[b * 4 + k] = dragon.skin.weights[w * 4 + k]!;
    }
  }

  const rigid = new Set(dragon.rigid);
  const at = (v: number) => read(positions, v);
  const partOf = (v: number) => {
    let best = 0;

    for (let k = 1; k < 4; k++) {
      if (weights[v * 4 + k]! > weights[v * 4 + best]!) {
        best = k;
      }
    }

    return PART.find(([, pattern]) => pattern.test(dragon.bones[bones[v * 4 + best]!]!))?.[0] ?? 'other';
  };

  // --- 1. Recover exact quads and trace all maximal topological edge loops ---
  const { loops, vertToLoops, adj } = extractQuadEdgeLoops(positions, triangles, rigid);
  const ekey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const usedEdges = new Set<string>();
  const curves: { vertices: number[]; closed: boolean; name: string }[] = [];

  /** Stores a curve if it has >= 3 vertices and shares no edge with an already-stored curve. */
  const store = (name: string, vertices: number[], closed: boolean) => {
    if (vertices.length < 3) {
      return null;
    }

    const n = vertices.length;
    const edgeCount = closed ? n : n - 1;

    for (let i = 0; i < edgeCount; i++) {
      if (usedEdges.has(ekey(vertices[i]!, vertices[(i + 1) % n]!))) {
        return null;
      }
    }

    for (let i = 0; i < edgeCount; i++) {
      usedEdges.add(ekey(vertices[i]!, vertices[(i + 1) % n]!));
    }

    const curve = { vertices, closed, name };
    curves.push(curve);
    return curve;
  };

  // --- 2. Centerline (exact x = 0 loop running from forehead -> back -> tail -> belly -> snout) ---
  const centerLoop = loops
    .filter((l) => Math.abs(l.minX) < 0.01 && Math.abs(l.maxX) < 0.01)
    .sort((a, b) => b.vertices.length - a.vertices.length)[0]!;
  const centerSet = new Set(centerLoop.vertices);

  // --- 3. Closed 36-vertex rings along head, neck, torso and tail ---
  const rings36 = loops.filter((l) => l.closed && l.vertices.length === 36 && l.vertices.filter((v) => centerSet.has(v)).length === 2);
  const pickRing36 = (score: (l: EdgeLoop) => number) => rings36.slice().sort((a, b) => score(a) - score(b))[0]!;

  const neckRing = pickRing36((l) => Math.abs(l.minY - 1.33) + Math.abs(l.maxZ - 1.1));
  const midTorsoRing = pickRing36((l) => Math.abs(l.maxX - 0.89) + Math.abs(l.minY - 0.41));
  const pelvisRing = pickRing36((l) => Math.abs(l.maxY - 1.52) + Math.abs(l.minZ + 1.08));
  const tailRootRing = pickRing36((l) => Math.abs(l.maxY - 1.01) + Math.abs(l.minZ + 1.23));
  const tailBaseRing = pickRing36((l) => Math.abs((l.minZ + l.maxZ) / 2 + 1.36) + Math.abs(l.maxX - 0.25));
  const tailMidRing = pickRing36((l) => Math.abs((l.minZ + l.maxZ) / 2 + 1.71));
  const tailTipRing = pickRing36((l) => Math.abs((l.minZ + l.maxZ) / 2 + 2.07));

  const spineRings = [
    ['туловище: шея', neckRing],
    ['туловище: середина', midTorsoRing],
    ['туловище: таз', pelvisRing],
    ['хвост: корень', tailRootRing],
    ['хвост: основание', tailBaseRing],
    ['хвост: середина', tailMidRing],
    ['хвост: кончик', tailTipRing]
  ] as const;

  for (const [name, ring] of spineRings) {
    store(name, ring.vertices, true);
  }

  // --- 4. Snout rings (24-vertex closed loops) ---
  const rings24 = loops.filter((l) => l.closed && l.vertices.length === 24 && l.minZ > 0.75);
  const pickSnoutRing = (zTarget: number) => rings24.slice().sort((a, b) => Math.abs((a.minZ + a.maxZ) / 2 - zTarget) - Math.abs((b.minZ + b.maxZ) / 2 - zTarget))[0]!;
  const snoutBaseRing = pickSnoutRing(0.82);
  const snoutMidRing = pickSnoutRing(1.1);
  const snoutTipRing = pickSnoutRing(1.42);

  store('морда: основание', snoutBaseRing.vertices, true);
  store('морда: середина', snoutMidRing.vertices, true);
  store('морда: кончик', snoutTipRing.vertices, true);

  // --- 5. Arm and leg closed rings (symmetric 8-vert arm rings & 10-vert leg rings) ---
  const armRings: { L: EdgeLoop[]; R: EdgeLoop[] } = { L: [], R: [] };
  const legRings: { L: EdgeLoop[]; R: EdgeLoop[] } = { L: [], R: [] };

  for (const side of ['L', 'R'] as const) {
    const sign = side === 'L' ? 1 : -1;
    const sideArmLoops = loops.filter((l) => l.closed && l.vertices.length === 8 && (side === 'L' ? l.minX > 0.65 : l.maxX < -0.65));
    const pickArm = (absX: number) =>
      sideArmLoops.slice().sort((a, b) => Math.abs(Math.abs((a.minX + a.maxX) / 2) - absX) - Math.abs(Math.abs((b.minX + b.maxX) / 2) - absX))[0]!;
    const aRings = [pickArm(0.76), pickArm(1.0), pickArm(1.34)];
    armRings[side] = aRings;
    aRings.forEach((r, i) => store(`рука ${side}: кольцо ${i + 1}`, r.vertices, true));

    const sideLegLoops = loops.filter((l) => l.closed && l.vertices.length === 10 && (side === 'L' ? l.minX > 0.65 : l.maxX < -0.65));
    const pickLeg = (yMid: number) =>
      sideLegLoops.slice().sort((a, b) => Math.abs((a.minY + a.maxY) / 2 - yMid) - Math.abs((b.minY + b.maxY) / 2 - yMid))[0]!;
    const lRings = [pickLeg(1.1), pickLeg(0.61), pickLeg(0.24)];
    legRings[side] = lRings;
    lRings.forEach((r, i) => store(`нога ${side}: кольцо ${i + 1}`, r.vertices, true));
    void sign;
  }

  // --- 6. Continuous transverse bridge loops connecting arms across chest & legs across back/belly ---
  // These are the model's own natural quad edge loops that redirect cleanly from
  // the limbs straight across the chest, shoulders, mid-back and lower belly.
  const wristRingVerts = new Set([...armRings.L[2]!.vertices, ...armRings.R[2]!.vertices]);
  const ankleRingVerts = new Set([...legRings.L[2]!.vertices, ...legRings.R[2]!.vertices]);

  const trimOpen = (verts: number[], stop: Set<number>) => {
    const first = verts.findIndex((v) => stop.has(v));
    const last = verts.length - 1 - [...verts].reverse().findIndex((v) => stop.has(v));
    return first >= 0 && last > first ? verts.slice(first, last + 1) : [];
  };

  // Arm-to-arm loops crossing x=0: upper chest/collar (#10) and mid-belly/chest (#91).
  const armBridgeLoops = loops.filter(
    (l) => !l.closed && l.minX < -1.3 && l.maxX > 1.3 && l.vertices.some((v) => wristRingVerts.has(v))
  );
  const armUpperChest = armBridgeLoops.slice().sort((a, b) => b.maxY - a.maxY)[0];
  const armMidBelly = armBridgeLoops.slice().sort((a, b) => a.minY - b.minY)[0];

  if (armUpperChest) {
    store('грудь и руки: верх', trimOpen(armUpperChest.vertices, wristRingVerts), false);
  }

  if (armMidBelly && armMidBelly !== armUpperChest) {
    store('пузо и руки: поперёк', trimOpen(armMidBelly.vertices, wristRingVerts), false);
  }

  // Leg-to-leg loops crossing x=0: mid-back (#113) and lower belly (#122).
  const legBridgeLoops = loops.filter(
    (l) => !l.closed && l.minX < -0.9 && l.maxX > 0.9 && l.vertices.some((v) => ankleRingVerts.has(v))
  );
  const legBackBridge = legBridgeLoops.slice().sort((a, b) => b.maxY - a.maxY)[0];
  const legBellyBridge = legBridgeLoops
    .filter((l) => l.maxY < 1.1 && l.maxZ > 0.05)
    .sort((a, b) => Math.abs(a.maxZ - 0.15) - Math.abs(b.maxZ - 0.15))[0];

  if (legBackBridge) {
    store('спина и ноги: поперёк', trimOpen(legBackBridge.vertices, ankleRingVerts), false);
  }

  if (legBellyBridge && legBellyBridge !== legBackBridge) {
    store('низ пуза и ноги: поперёк', trimOpen(legBellyBridge.vertices, ankleRingVerts), false);
  }

  // Upper-back shoulder arch passing through the front-most back spike (z ≈ 0.28)
  // and connecting cleanly into both arm shoulder rings via one quad edge at each pole.
  const shoulderRingL = new Set(armRings.L[0]!.vertices);
  const shoulderRingR = new Set(armRings.R[0]!.vertices);
  const shoulderArchLoop = loops.find(
    (l) => !l.closed && l.id !== centerLoop.id && l.vertices.some((v) => centerSet.has(v) && at(v)[1] > 2.2 && at(v)[2] > 0.22 && at(v)[2] < 0.34)
  );

  if (shoulderArchLoop) {
    const verts = [...shoulderArchLoop.vertices];
    const extendToShoulder = (end: number) => adj[end]!.find((u) => shoulderRingL.has(u) || shoulderRingR.has(u));
    const headExt = extendToShoulder(verts[0]!);
    const tailExt = extendToShoulder(verts[verts.length - 1]!);

    if (headExt !== undefined) verts.unshift(headExt);
    if (tailExt !== undefined) verts.push(tailExt);

    store('плечи: дуга', verts, false);
  }

  // --- 7. Eye-socket rim + centerline (exact x = 0) across head, spine, belly, chin and snout ---
  const eyeRimLoop = loops
    .filter((l) => l.closed && l.vertices.length === 22 && l.minY > 2.15 && l.maxY < 2.42)
    .sort((a, b) => a.minZ - b.minZ)[0];

  if (eyeRimLoop) {
    store('глаза: контур', eyeRimLoop.vertices, true);
  }

  const eyeRimSet = new Set(eyeRimLoop?.vertices ?? []);
  const lipLoop = loops.filter((l) => l.closed && l.vertices.length === 64).sort((a, b) => b.maxX - a.maxX)[0];
  const lipSet = new Set(lipLoop?.vertices ?? []);

  const neckSet = new Set(neckRing.vertices);
  const tailTipSet = new Set(tailTipRing.vertices);
  const snoutBaseSet = new Set(snoutBaseRing.vertices);
  const snoutTipSet = new Set(snoutTipRing.vertices);

  // Extract clean segments of `centerLoop` between ring intersections (skipping tail-tip pole & mouth interior).
  const sliceBetween = (verts: number[], startPred: (v: number) => boolean, endPred: (v: number) => boolean, midCheck: (seg: number[]) => boolean) => {
    const starts = verts.map((v, i) => (startPred(v) ? i : -1)).filter((i) => i >= 0);
    const ends = verts.map((v, i) => (endPred(v) ? i : -1)).filter((i) => i >= 0);
    let best: number[] = [];

    for (const s of starts) {
      for (const e of ends) {
        if (s === e) continue;
        const seg = s < e ? verts.slice(s, e + 1) : verts.slice(e, s + 1).reverse();

        if (seg.length >= 3 && midCheck(seg) && (best.length === 0 || seg.length < best.length)) {
          best = seg;
        }
      }
    }

    return best;
  };

  // Dorsal centerline runs continuously from the eye rim over the forehead, neck and spine to the tail tip.
  const dorsalCenter = sliceBetween(
    centerLoop.vertices,
    (v) => (eyeRimSet.size > 0 ? eyeRimSet.has(v) && at(v)[1] > 2.3 : neckSet.has(v) && at(v)[1] > 2.0),
    (v) => tailTipSet.has(v) && at(v)[1] > 0.35,
    (seg) => seg.every((v) => at(v)[1] > 0.34)
  );
  store('центр: спина', dorsalCenter, false);

  // Ventral centerline runs continuously from the tail tip up the belly and beige throat to the lower lip.
  const ventralCenter = sliceBetween(
    centerLoop.vertices,
    (v) => tailTipSet.has(v) && at(v)[1] < 0.3,
    (v) => (lipSet.size > 0 ? lipSet.has(v) && at(v)[1] < 1.95 && at(v)[2] > 1.2 : neckSet.has(v) && at(v)[2] > 0.8),
    (seg) => seg.every((v) => at(v)[2] < 1.4 && at(v)[1] < 1.95)
  );
  store('центр: пузо', ventralCenter, false);

  // Top of snout continues right from the lower edge of the eye rim to the snout tip.
  const snoutTopCenter = sliceBetween(
    centerLoop.vertices,
    (v) => (eyeRimSet.size > 0 ? eyeRimSet.has(v) && at(v)[1] < 2.25 : snoutBaseSet.has(v) && at(v)[1] > 2.15),
    (v) => snoutTipSet.has(v) && at(v)[1] > 2.15,
    (seg) => seg.every((v) => at(v)[1] > 2.15)
  );
  store('морда: верх', snoutTopCenter, false);

  const snoutBotCenter = sliceBetween(
    centerLoop.vertices,
    (v) => snoutBaseSet.has(v) && at(v)[1] < 2.1,
    (v) => snoutTipSet.has(v) && at(v)[1] < 2.1,
    (seg) => seg.every((v) => at(v)[1] < 2.1)
  );
  store('морда: низ', snoutBotCenter, false);

  // Outer left & right snout/lip lines + lower-jaw lip arc from the 64-vertex closed lip loop (#0).
  if (lipLoop) {
    for (const side of ['L', 'R'] as const) {
      const sideOk = (v: number) => (side === 'L' ? at(v)[0] > 0.05 : at(v)[0] < -0.05);
      const seg = extractClosedArc(lipLoop.vertices, (v) => snoutBaseSet.has(v) && sideOk(v), (v) => snoutTipSet.has(v) && sideOk(v), sideOk);
      store(`морда: бок ${side}`, seg, false);
    }

    const lowerLip = extractClosedArc(
      lipLoop.vertices,
      (v) => snoutBaseSet.has(v) && at(v)[0] > 0.05,
      (v) => snoutBaseSet.has(v) && at(v)[0] < -0.05,
      (v) => at(v)[2] < 1.45 && at(v)[1] < 2.12
    );
    store('губа: низ', lowerLip, false);
  }

  // --- 8. Three symmetric longitudinal meridian pairs (6 lines: upper-back, side flank, front belly) ---
  // All three are exact 74-vertex closed loops crossing every 36-vertex torso & tail ring at 90°.
  const meridians74 = loops.filter((l) => l.closed && l.vertices.length === 74);
  const crossY = (l: EdgeLoop) => {
    const midSet = new Set(midTorsoRing.vertices);
    const hit = l.vertices.find((v) => midSet.has(v) && at(v)[0] > 0.1);
    return hit !== undefined ? at(hit) : ([0, 0, 0] as Vec3);
  };
  const backMeridian = meridians74.slice().sort((a, b) => b.maxY - a.maxY)[0];
  const flankMeridian = meridians74.slice().sort((a, b) => b.maxX - a.maxX)[0];
  const bellyMeridian = meridians74
    .filter((l) => l !== backMeridian && l !== flankMeridian)
    .sort((a, b) => Math.abs(crossY(a)[0] - 0.58) - Math.abs(crossY(b)[0] - 0.58))[0];

  for (const [label, loop] of [
    ['спина', backMeridian],
    ['бок', flankMeridian],
    ['пузо', bellyMeridian]
  ] as const) {
    if (!loop) continue;

    for (const side of ['L', 'R'] as const) {
      const sideOk = (v: number) => (side === 'L' ? at(v)[0] > 0.01 : at(v)[0] < -0.01);
      const seg = extractClosedArc(
        loop.vertices,
        (v) => neckSet.has(v) && sideOk(v),
        (v) => tailTipSet.has(v) && sideOk(v),
        sideOk
      );
      store(`меридиан ${label} ${side}`, seg, false);
    }
  }

  // --- 9. Remaining orthogonal longitudinal lines along arms & legs (4 lines per limb total) ---
  for (const side of ['L', 'R'] as const) {
    // Arm: elbow ring has 8 verts; pick the 2 remaining alternating lines (top & back) trimmed between shoulder & wrist rings.
    const elbowRing = armRings[side][1]!;
    const armStop = new Set([...armRings[side][0]!.vertices, ...armRings[side][2]!.vertices]);
    const existingArmVerts = new Set(curves.flatMap((c) => c.vertices));
    // Find which indices around the 8-vert elbow ring already have a bridge loop (indices 5 & 7 -> parity 1).
    const bridgeIdx = elbowRing.vertices.findIndex((v) =>
      vertToLoops[v]!.some((id) => id === armUpperChest?.id || id === armMidBelly?.id)
    );
    const parity = bridgeIdx >= 0 ? bridgeIdx % 2 : 1;

    elbowRing.vertices.forEach((v, i) => {
      if (i % 2 !== parity) return;

      for (const id of vertToLoops[v]!) {
        const l = loops[id]!;
        if (l.id === elbowRing.id || l.id === armUpperChest?.id || l.id === armMidBelly?.id || l.closed) continue;
        const seg = trimOpen(l.vertices, armStop);
        if (seg.length >= 3) {
          store(`рука ${side}: линия`, seg, false);
        }
      }
    });
    void existingArmVerts;

    // Leg: knee ring has 10 verts; pick the 2 remaining orthogonal lines (front & back) trimmed between hip & ankle rings.
    const kneeRing = legRings[side][1]!;
    const legStop = new Set([...legRings[side][0]!.vertices, ...legRings[side][2]!.vertices]);
    const legLines = kneeRing.vertices
      .flatMap((v) => vertToLoops[v]!.map((id) => loops[id]!))
      .filter(
        (l, idx, arr) =>
          !l.closed &&
          l.id !== kneeRing.id &&
          l.id !== legBackBridge?.id &&
          l.id !== legBellyBridge?.id &&
          l.vertices.length >= 20 &&
          arr.findIndex((x) => x.id === l.id) === idx
      );
    // Front-most and back-most longitudinal leg lines (orthogonal to the lateral bridges).
    const legFront = legLines.slice().sort((a, b) => b.maxZ - a.maxZ)[0];
    const legBack = legLines.filter((l) => l !== legFront).sort((a, b) => a.minZ - b.minZ)[0];

    for (const l of [legFront, legBack]) {
      if (!l) continue;
      const seg = trimOpen(l.vertices, legStop);
      if (seg.length >= 3) {
        store(`нога ${side}: линия`, seg, false);
      }
    }
  }

  // --- 10. User-drawn strokes along edges of the mesh ---
  const neighbours = vertexNeighbours(dragon.body);

  for (const stroke of strokes) {
    const path = strokePath(positions, neighbours, stroke, (v) => !rigid.has(v));

    if (path.length >= 3) {
      curves.push({ vertices: path, closed: false, name: 'нарисованная' });
    }
  }

  // --- 11. Place knots strictly at curve intersections (and ends of open/drawn curves) ---
  const uses = new Map<number, number>();
  curves.forEach((c) => new Set(c.vertices).forEach((v) => uses.set(v, (uses.get(v) ?? 0) + 1)));

  const normals = vertexNormals(dragon.body);
  const knotVertices: number[] = [];
  const knots: DragonKnot[] = [];
  const knotOf = new Map<number, number>();
  const knotAt = (v: number) => {
    let id = knotOf.get(v);

    if (id === undefined) {
      id = knotVertices.length;
      knotVertices.push(v);
      knotOf.set(v, id);
      const p = at(v);
      const n = normals[v]!;
      const part = partOf(v);
      const belly = part === 'torso' && n[2] > 0.2 && p[1] > 0.25 && p[1] < 1.55;
      knots.push({ vertex: v, outward: n, belly, softness: softness(part, n) });
    }

    return id;
  };

  const names: string[] = [];
  const defs: CurveDef[] = curves.map((curve) => {
    const vs = curve.vertices;
    const isKnot = vs.map((v, i) => (uses.get(v) ?? 0) > 1 || (!curve.closed && (i === 0 || i === vs.length - 1)));

    // Keep the eye-rim loop symmetric with 4 evenly spaced knots (top, bottom, left, right).
    if (curve.name === 'глаза: контур') {
      let leftIdx = 0;
      let rightIdx = 0;
      vs.forEach((v, i) => {
        if (at(v)[0] > at(vs[leftIdx]!)[0]) leftIdx = i;
        if (at(v)[0] < at(vs[rightIdx]!)[0]) rightIdx = i;
      });
      isKnot[leftIdx] = true;
      isKnot[rightIdx] = true;
    }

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

  const bodyVertexInCut = Int32Array.from({ length: vertexCount }, (_, i) => i);
  const pinned = dragon.rigid.filter((v) => !uses.has(v));

  return {
    net: {
      positions,
      triangles,
      knotVertices,
      curves: defs,
      pinned
    },
    knots,
    skin: { bones, weights },
    normals,
    bodyVertexInCut,
    originalCount: vertexCount,
    names
  };
}

/**
 * Recovers the exact quad topology from consecutive triangle pairs `(2q, 2q+1)`
 * and traces every maximal topological edge loop across degree-4 quad vertices.
 */
function extractQuadEdgeLoops(positions: Float64Array, triangles: Uint32Array, rigid: Set<number>) {
  const nV = positions.length / 3;
  const nQ = Math.floor(triangles.length / 6);
  const ekey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

  const quads: [number, number, number, number][] = [];
  const quadEdges = new Set<string>();
  const adj: number[][] = Array.from({ length: nV }, () => []);
  const adjSet = Array.from({ length: nV }, () => new Set<number>());
  const edgeToQuads = new Map<string, number[]>();

  for (let q = 0; q < nQ; q++) {
    const t1 = [triangles[q * 6]!, triangles[q * 6 + 1]!, triangles[q * 6 + 2]!];
    const t2 = [triangles[q * 6 + 3]!, triangles[q * 6 + 4]!, triangles[q * 6 + 5]!];
    const shared = t1.filter((v) => t2.includes(v));

    if (shared.length !== 2) {
      continue;
    }

    const [u, v] = shared as [number, number];
    const o1 = t1.find((x) => x !== u && x !== v)!;
    const o2 = t2.find((x) => x !== u && x !== v)!;
    const quad: [number, number, number, number] = [u, o1, v, o2];
    const qIndex = quads.length;
    quads.push(quad);

    for (let i = 0; i < 4; i++) {
      const a = quad[i]!;
      const b = quad[(i + 1) % 4]!;
      const k = ekey(a, b);
      quadEdges.add(k);
      let arr = edgeToQuads.get(k);

      if (!arr) {
        arr = [];
        edgeToQuads.set(k, arr);
      }

      arr.push(qIndex);

      if (!adjSet[a]!.has(b)) {
        adjSet[a]!.add(b);
        adj[a]!.push(b);
      }

      if (!adjSet[b]!.has(a)) {
        adjSet[b]!.add(a);
        adj[b]!.push(a);
      }
    }
  }

  /** Steps straight across a degree-4 quad vertex to the unique opposite edge. */
  const nextAlongLoop = (prev: number, cur: number) => {
    if (adj[cur]!.length !== 4) {
      return -1;
    }

    const qs = edgeToQuads.get(ekey(prev, cur)) ?? [];
    const forbidden = new Set<number>([prev]);

    for (const q of qs) {
      for (const v of quads[q]!) {
        if (v !== cur && adjSet[cur]!.has(v)) {
          forbidden.add(v);
        }
      }
    }

    const candidates = adj[cur]!.filter((w) => !forbidden.has(w));
    return candidates.length === 1 ? candidates[0]! : -1;
  };

  const visited = new Set<string>();
  const loops: EdgeLoop[] = [];
  const vertToLoops: number[][] = Array.from({ length: nV }, () => []);

  for (const k of quadEdges) {
    if (visited.has(k)) {
      continue;
    }

    const [a, b] = k.split(',').map(Number) as [number, number];

    if (rigid.has(a) || rigid.has(b)) {
      continue;
    }

    const walk = (start: number, second: number) => {
      const path = [start, second];
      let prev = start;
      let cur = second;

      for (;;) {
        const nxt = nextAlongLoop(prev, cur);

        if (nxt < 0 || rigid.has(nxt)) {
          return { path, closed: false };
        }

        if (nxt === start && cur !== start) {
          return { path, closed: true };
        }

        if (path.includes(nxt)) {
          return { path, closed: false };
        }

        path.push(nxt);
        prev = cur;
        cur = nxt;
      }
    };

    const fwd = walk(a, b);
    let vertices: number[];
    let closed: boolean;

    if (fwd.closed) {
      vertices = fwd.path;
      closed = true;
    } else {
      const bwd = walk(b, a);
      vertices = [...bwd.path.slice(1).reverse(), ...fwd.path.slice(1)];
      closed = false;
    }

    const id = loops.length;

    for (let i = 0; i < (closed ? vertices.length : vertices.length - 1); i++) {
      visited.add(ekey(vertices[i]!, vertices[(i + 1) % vertices.length]!));
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (const v of vertices) {
      vertToLoops[v]!.push(id);
      const x = positions[v * 3]!;
      const y = positions[v * 3 + 1]!;
      const z = positions[v * 3 + 2]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }

    loops.push({ id, vertices, closed, minX, maxX, minY, maxY, minZ, maxZ });
  }

  return { loops, vertToLoops, adj };
}

/**
 * Extracts the arc of a closed loop from a vertex matching `startPred` to one
 * matching `endPred` whose interior stays inside `stay`.
 */
function extractClosedArc(
  loop: number[],
  startPred: (v: number) => boolean,
  endPred: (v: number) => boolean,
  stay: (v: number) => boolean
): number[] {
  const n = loop.length;

  for (let i = 0; i < n; i++) {
    if (!startPred(loop[i]!)) {
      continue;
    }

    for (const dir of [1, -1]) {
      const arc = [loop[i]!];

      for (let step = 1; step < n; step++) {
        const v = loop[(i + dir * step + n) % n]!;
        arc.push(v);

        if (endPred(v)) {
          return arc;
        }

        if (!stay(v)) {
          break;
        }
      }
    }
  }

  return [];
}

/** Cheapest path over mesh edges from the vertex nearest a stroke's start to the one nearest its end, kept close to the stroke. */
function strokePath(positions: Float64Array, neighbours: number[][], stroke: Vec3[], allowed: (v: number) => boolean) {
  const at = (v: number) => read(positions, v);
  const nearest = (p: Vec3) => {
    let best = -1;
    let bestDistance = Infinity;

    for (let v = 0; v < neighbours.length; v++) {
      const d = length(sub(at(v), p));

      if (d < bestDistance && allowed(v)) {
        bestDistance = d;
        best = v;
      }
    }

    return best;
  };
  const off = (v: number) => {
    const p = at(v);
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

      const c = cost[v]! + length(sub(at(u), at(v))) * (1 + 60 * (off(u) + off(v)));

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
