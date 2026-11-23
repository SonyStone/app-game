import type { BonePose, Dragon } from './dragon';
import type { DragonCurvenet, DragonKnot } from './dragon-curves';
import { dualQuaternionSkin, rotate } from './dragon-rig';
import { read } from './mesh-build';
import type { PinnedPose } from './profile-mover';
import { add, scale, sub, type Vec3 } from './vec3';

/** The belly control's push on a knot at rest, along its normal, strongest on the front middle of the belly. */
export function bellyOffset(knot: DragonKnot, rest: Vec3, belly: number): Vec3 {
  if (!knot.belly || belly === 0) {
    return [0, 0, 0];
  }

  const front = Math.max(knot.outward[2], 0);
  return scale(knot.outward, belly * BELLY_PUSH * Math.exp(-(((rest[1] - BELLY_HEIGHT) / BELLY_REACH) ** 2)) * front * front);
}

/**
 * Poses the pinned extremities (hands, feet, wings, eyes) for the Profile
 * Mover's boundary conditions: position and 3×3 rotation gradient per pinned
 * vertex from the dragon's rig.
 */
export function pinnedExtremityPose(curvenet: DragonCurvenet, transforms: BonePose): PinnedPose {
  const pinned = curvenet.net.pinned ?? [];
  const positions = new Float64Array(pinned.length * 3);
  const gradients = new Float64Array(pinned.length * 9);

  for (let i = 0; i < pinned.length; i++) {
    const v = pinned[i]!;
    const { point, rotation } = dualQuaternionSkin(curvenet.skin, v, transforms, read(curvenet.net.positions, v));
    positions.set(point, i * 3);
    gradients.set(rotation, i * 9);
  }

  return { positions, gradients };
}

/**
 * Assembles all welded vertices of the dragon directly from the Profile
 * Mover's posed cut-mesh positions (no skinning on the body itself): original
 * body vertices are copied straight out of the solver result, and loose pieces
 * (spikes, teeth, claws) ride rigidly on their anchor body vertices via Horn's
 * best-fit rotation, while rigid-bone pieces (wings, eyes) follow their bones.
 */
export function assembleDragonFromCurvenet(
  dragon: Dragon,
  curvenet: DragonCurvenet,
  solvedCutPositions: Float64Array,
  transforms: BonePose,
  rotations: Quat[]
): Float64Array {
  const out = new Float64Array(dragon.welded.length);
  const body = new Float64Array(dragon.body.positions.length);

  dragon.bodyToWelded.forEach((w, b) => {
    const c = curvenet.bodyVertexInCut[b]!;
    const x = solvedCutPositions[c * 3]!;
    const y = solvedCutPositions[c * 3 + 1]!;
    const z = solvedCutPositions[c * 3 + 2]!;
    body[b * 3] = x;
    body[b * 3 + 1] = y;
    body[b * 3 + 2] = z;
    out[w * 3] = x;
    out[w * 3 + 1] = y;
    out[w * 3 + 2] = z;
  });

  dragon.passengers.forEach((piece, i) => {
    if (piece.anchors.length === 0) {
      for (const v of piece.vertices) {
        out.set(dualQuaternionSkin(dragon.skin, v, transforms, read(dragon.welded, v)).point, v * 3);
      }

      return;
    }

    const rest = piece.anchors.map((a) => read(dragon.body.positions, a));
    const moved = piece.anchors.map((a) => read(body, a));
    const c0 = centroid(rest);
    const c1 = centroid(moved);
    const q = bestRotation(
      rest.map((p) => sub(p, c0)),
      moved.map((p) => sub(p, c1)),
      rotations[i] ?? [0, 0, 0, 1]
    );
    rotations[i] = q;

    for (const v of piece.vertices) {
      out.set(add(rotate(q, sub(read(dragon.welded, v), c0)), c1), v * 3);
    }
  });

  return out;
}

type Quat = [number, number, number, number];

/** How far the belly control pushes the front of the belly at its fullest, in metres. */
const BELLY_PUSH = 0.32;

/** Height of the fullest part of the belly and how far up and down the push reaches, in metres. */
const BELLY_HEIGHT = 0.9;
const BELLY_REACH = 0.55;

function centroid(points: Vec3[]): Vec3 {
  return scale(
    points.reduce<Vec3>((s, p) => add(s, p), [0, 0, 0]),
    1 / points.length
  );
}

/**
 * The rotation taking centred points `a` onto centred points `b` in the least
 * squares sense (Horn 1987): the dominant eigenvector of a 4×4 matrix, found
 * by power iteration from the previous frame's answer.
 */
function bestRotation(a: Vec3[], b: Vec3[], start: Quat): Quat {
  const s = [0, 0, 0, 0, 0, 0, 0, 0, 0];

  a.forEach((p, i) => {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        s[r * 3 + c]! += p[r]! * b[i]![c]!;
      }
    }
  });

  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = s as [number, number, number, number, number, number, number, number, number];
  const n = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz]
  ];
  const shift = s.reduce((sum, x) => sum + Math.abs(x), 0);
  // Power iteration works on (w, x, y, z); quaternions here are (x, y, z, w).
  let v = [start[3], start[0], start[1], start[2]];

  for (let iteration = 0; iteration < 40; iteration++) {
    const next = n.map((row, r) => row.reduce((sum, x, c) => sum + x * v[c]!, 0) + shift * v[r]!);
    const length = Math.hypot(...next);
    v = next.map((x) => x / length);
  }

  return [v[1]!, v[2]!, v[3]!, v[0]!];
}
