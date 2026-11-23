import type { BonePose, Dragon, SkinWeights } from './dragon';
import { add, cross, scale, sub, type Vec3 } from './vec3';

/** Hand controls on top of the model's own animation; angles in degrees. */
export type DragonPose = {
  /** Head turn left and right. */
  headTurn: number;
  /** Head nod down (positive) or up. */
  headNod: number;
  /** Upper body leaning forward (positive) or back. */
  lean: number;
  /** Upper body twisting around the spine, where LBS collapses into a candy wrapper. */
  twist: number;
  /** Both arms raised. */
  armsUp: number;
  /** Tail curled up (positive) or down, spread over its three bones. */
  tailCurl: number;
  /** Tail swung sideways. */
  tailSwing: number;
  /** Tail twisted around its own axis. */
  tailTwist: number;
  /** Legs swung forward and back in opposite directions. */
  step: number;
  /** Belly pushed out, 0 to 1. Moves curvenet knots only; skinning cannot show it. */
  belly: number;
};

export const restDragonPose: DragonPose = {
  headTurn: 0,
  headNod: 0,
  lean: 0,
  twist: 0,
  armsUp: 0,
  tailCurl: 0,
  tailSwing: 0,
  tailTwist: 0,
  step: 0,
  belly: 0
};

type Quat = [number, number, number, number];

/** World transforms of every bone at `frame` (fractional, looping) of the baked animation. */
export function animationFrame(frames: BonePose[], frame: number): BonePose {
  const n = frames.length;
  const f = ((frame % n) + n) % n;
  const a = frames[Math.floor(f)]!;
  const b = frames[(Math.floor(f) + 1) % n]!;
  const u = f - Math.floor(f);
  return {
    q: a.q.map((qa, i) => nlerp(qa, b.q[i]!, u)),
    t: a.t.map((ta, i) => add(scale(ta, 1 - u), scale(b.t[i]!, u)))
  };
}

/**
 * Applies the hand controls to world bone transforms. The model's bones have
 * no hierarchy, so each control rotates a named group of bones about the
 * current position of the group's root joint, outermost groups first.
 */
export function applyControls(dragon: Dragon, world: BonePose, pose: DragonPose): BonePose {
  const q = world.q.map((x) => [...x] as Quat);
  const t = world.t.map((x) => [...x] as Vec3);
  const index = (name: string) => dragon.bones.indexOf(name);
  const rotateGroup = (pattern: RegExp, pivotBone: string, r: Quat) => {
    const pivot = [...t[index(pivotBone)]!] as Vec3;

    dragon.bones.forEach((name, i) => {
      if (pattern.test(name)) {
        q[i] = mulQuat(r, q[i]!);
        t[i] = add(rotate(r, sub(t[i]!, pivot)), pivot);
      }
    });
  };
  const deg = (axis: Vec3, degrees: number) => axisAngle(axis, (degrees * Math.PI) / 180);

  if (pose.twist !== 0) {
    rotateGroup(MID_AND_UPPER, 'spine_2_C_1', deg([0, 1, 0], pose.twist * 0.45));
    rotateGroup(UPPER_BODY, 'spine_3_L_1', deg([0, 1, 0], pose.twist * 0.55));
  }

  rotateGroup(UPPER_BODY, 'spine_2_C_1', deg([1, 0, 0], pose.lean));
  rotateGroup(HEAD, 'head_1_C_1', mulQuat(deg([0, 1, 0], pose.headTurn), deg([1, 0, 0], pose.headNod)));

  for (const [side, sign] of [
    ['L', 1],
    ['R', -1]
  ] as const) {
    rotateGroup(new RegExp(`^(arm|finger)_\\d_${side}_`), `arm_1_${side}_1`, deg([0, 0, 1], sign * pose.armsUp));
    rotateGroup(new RegExp(`^(leg_\\d|heel_1)_${side}_`), `leg_1_${side}_1`, deg([1, 0, 0], -sign * pose.step));
  }

  const tail = mulQuat(
    deg([0, 0, 1], pose.tailTwist / 3),
    mulQuat(deg([0, 1, 0], pose.tailSwing / 3), deg([1, 0, 0], pose.tailCurl * 35))
  );
  rotateGroup(/^tail_[123]/, 'tail_1_C_1', tail);
  rotateGroup(/^tail_[23]/, 'tail_2_C_1', tail);
  rotateGroup(/^tail_3/, 'tail_3_C_1', tail);

  return { q, t };
}

/** Skinning transforms: each bone's current transform after the inverse of its bind transform. */
export function skinTransforms(world: BonePose, bind: BonePose): BonePose {
  const q = world.q.map((qw, i) => mulQuat(qw, conjugate(bind.q[i]!)));
  return { q, t: world.t.map((tw, i) => sub(tw, rotate(q[i]!, bind.t[i]!))) };
}

/**
 * Dual quaternion skinning of one point by the influences of vertex `v`.
 *
 * @returns The skinned point and the blended rotation as a row-major 3×3 matrix.
 */
export function dualQuaternionSkin(skin: SkinWeights, v: number, transforms: BonePose, p: Vec3): { point: Vec3; rotation: number[] } {
  const real: Quat = [0, 0, 0, 0];
  const dual: Quat = [0, 0, 0, 0];
  const lead = transforms.q[skin.bones[v * 4]!]!;

  for (let k = 0; k < 4; k++) {
    const w = skin.weights[v * 4 + k]!;

    if (w === 0) {
      continue;
    }

    const b = skin.bones[v * 4 + k]!;
    const q = transforms.q[b]!;
    const t = transforms.t[b]!;
    const sign = q[0] * lead[0] + q[1] * lead[1] + q[2] * lead[2] + q[3] * lead[3] < 0 ? -w : w;
    const d = mulQuat([t[0], t[1], t[2], 0], q);

    for (let c = 0; c < 4; c++) {
      real[c]! += sign * q[c]!;
      dual[c]! += sign * 0.5 * d[c]!;
    }
  }

  const norm = Math.hypot(...real);
  const r = real.map((x) => x / norm) as Quat;
  const d = dual.map((x) => x / norm) as Quat;
  const t = mulQuat(d, conjugate(r));
  return { point: add(rotate(r, p), [2 * t[0], 2 * t[1], 2 * t[2]]), rotation: quatToMatrix(r) };
}

/** Linear blend skinning of all `rest` points (xyz each) by their influences. */
export function linearBlendSkin(skin: SkinWeights, transforms: BonePose, rest: Float64Array): Float64Array {
  const out = new Float64Array(rest.length);
  const matrices = transforms.q.map(quatToMatrix);

  for (let v = 0; v < rest.length / 3; v++) {
    const x = rest[v * 3]!;
    const y = rest[v * 3 + 1]!;
    const z = rest[v * 3 + 2]!;

    for (let k = 0; k < 4; k++) {
      const w = skin.weights[v * 4 + k]!;

      if (w === 0) {
        continue;
      }

      const b = skin.bones[v * 4 + k]!;
      const m = matrices[b]!;
      const t = transforms.t[b]!;
      out[v * 3]! += w * (m[0]! * x + m[1]! * y + m[2]! * z + t[0]);
      out[v * 3 + 1]! += w * (m[3]! * x + m[4]! * y + m[5]! * z + t[1]);
      out[v * 3 + 2]! += w * (m[6]! * x + m[7]! * y + m[8]! * z + t[2]);
    }
  }

  return out;
}

/** Bones carried by the mid-spine twist. */
const MID_AND_UPPER = /^(spine_[23]|belly|head|jaw|tongue|mouth|brow|nostril|eye|wing|arm|finger)/;

/** Bones the upper-body lean and upper twist carry. */
const UPPER_BODY = /^(spine_3|head|jaw|tongue|mouth|brow|nostril|eye|wing|arm|finger)/;

/** Bones of the head and face. */
const HEAD = /^(head|jaw|tongue|mouth|brow|nostril|eye)/;

function nlerp(a: Quat, b: Quat, u: number): Quat {
  const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  const q = a.map((x, i) => x * (1 - u) + s * b[i]! * u) as Quat;
  const n = Math.hypot(...q);
  return q.map((x) => x / n) as Quat;
}

function axisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

function conjugate(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

function mulQuat(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
  ];
}

export function rotate(q: Quat, v: Vec3): Vec3 {
  const u: Vec3 = [q[0], q[1], q[2]];
  const t = scale(cross(u, v), 2);
  return add(add(v, scale(t, q[3])), cross(u, t));
}

function quatToMatrix(q: Quat): number[] {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y - z * w),
    2 * (x * z + y * w),
    2 * (x * y + z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z - x * w),
    2 * (x * z - y * w),
    2 * (y * z + x * w),
    1 - 2 * (x * x + y * y)
  ];
}
