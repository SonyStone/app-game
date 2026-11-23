import type { BonePose, Dragon } from './dragon';
import type { DragonKnot } from './dragon-curves';
import { dualQuaternionSkin, rotate } from './dragon-rig';
import { read } from './mesh-build';
import { add, scale, sub, type Vec3 } from './vec3';

/**
 * Where a knot's rest position `base` goes in the current pose, and the
 * rotation it turns by: dual quaternion skinning with the knot vertex's own
 * bone weights. The rotation (row-major 3×3) takes offsets between rest and
 * posed space.
 */
export function knotFrame(dragon: Dragon, knot: DragonKnot, transforms: BonePose, base: Vec3) {
  return dualQuaternionSkin(dragon.skin, dragon.bodyToWelded[knot.vertex]!, transforms, base);
}

/** The belly control's push on a knot at rest, along its normal, strongest on the front middle of the belly. */
export function bellyOffset(knot: DragonKnot, rest: Vec3, belly: number): Vec3 {
  if (!knot.belly || belly === 0) {
    return [0, 0, 0];
  }

  const front = Math.max(knot.outward[2], 0);
  return scale(knot.outward, belly * BELLY_PUSH * Math.exp(-(((rest[1] - BELLY_HEIGHT) / BELLY_REACH) ** 2)) * front * front);
}

/**
 * All welded vertices of the posed dragon: the curve-shaped rest body posed by
 * dual quaternion skinning, and every other piece either skinned with its own
 * bones or carried rigidly by its anchor vertices on the body (the best-fit
 * rotation of the anchors, Horn's method, plus their centroid's move).
 */
export function poseShapedDragon(dragon: Dragon, shaped: Float64Array, transforms: BonePose, rotations: Quat[]): Float64Array {
  const out = new Float64Array(dragon.welded.length);
  const body = new Float64Array(shaped.length);

  dragon.bodyToWelded.forEach((w, b) => {
    const p = dualQuaternionSkin(dragon.skin, w, transforms, read(shaped, b)).point;
    body.set(p, b * 3);
    out.set(p, w * 3);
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
const BELLY_PUSH = 0.3;

/** Height of the fullest part of the belly and how far up and down the push reaches, in metres. */
const BELLY_HEIGHT = 0.85;
const BELLY_REACH = 0.5;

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
