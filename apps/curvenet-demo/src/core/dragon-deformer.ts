import type { BonePose, Dragon } from './dragon';
import { dualQuaternionSkin, rotate, type DragonPose } from './dragon-rig';
import { read } from './mesh-build';
import type { PinnedPose } from './profile-mover';
import { add, scale, sub, type Vec3 } from './vec3';

/**
 * Where the rig puts each curvenet knot. The belly control first pushes the
 * front torso knots outwards at rest; then every knot is skinned with dual
 * quaternions, which blend rotations instead of positions, so knots on a
 * twisted or bent ring keep their distance from the bone.
 */
export function rigKnots(dragon: Dragon, transforms: BonePose, pose: DragonPose): Vec3[] {
  return dragon.knots.map((knot) => {
    const v = knot.vertex;
    let p = read(dragon.body.positions, v);

    if (knot.part === 'torso') {
      const front = Math.max(knot.outward[2], 0);
      p = add(p, scale(knot.outward, pose.belly * BELLY_PUSH * Math.exp(-(((p[1] - BELLY_HEIGHT) / BELLY_REACH) ** 2)) * front * front));
    }

    return dualQuaternionSkin(dragon.skin, dragon.bodyToWelded[v]!, transforms, p).point;
  });
}

/** Positions and rotations of the pinned body vertices (head, hands, feet, wings), by dual quaternion skinning. */
export function pinnedPose(dragon: Dragon, transforms: BonePose): PinnedPose {
  const pinned = dragon.body.pinned;
  const positions = new Float64Array(pinned.length * 3);
  const gradients = new Float64Array(pinned.length * 9);

  pinned.forEach((v, i) => {
    const { point, rotation } = dualQuaternionSkin(dragon.skin, dragon.bodyToWelded[v]!, transforms, read(dragon.body.positions, v));
    positions.set(point, i * 3);
    gradients.set(rotation, i * 9);
  });

  return { positions, gradients };
}

/**
 * All welded vertices for the curvenet result: the body from the solve, and
 * every other piece either skinned with its own bones or carried rigidly by
 * its anchor vertices on the body (the best-fit rotation of the anchors,
 * Horn's method, plus their centroid's move).
 */
export function assembleCurvenetDragon(dragon: Dragon, body: Float64Array, transforms: BonePose, rotations: Quat[]): Float64Array {
  const out = new Float64Array(dragon.welded.length);
  dragon.bodyToWelded.forEach((w, b) => out.set(body.subarray(b * 3, b * 3 + 3), w * 3));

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

/** How far the belly control pushes the front of the torso at its fullest, in metres. */
const BELLY_PUSH = 0.38;

/** Height of the fullest part of the belly and how far up and down the push reaches, in metres. */
const BELLY_HEIGHT = 0.85;
const BELLY_REACH = 0.45;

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
