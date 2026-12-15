import type { Limb } from './limb';
import { add, rotateAbout, scale, sub, type Vec3 } from './vec3';

/** Pose of the two-bone limb: the upper part bends at the elbow and twists along itself. */
export type LimbPose = {
  /** Elbow bend in degrees, folding the upper part towards +x. */
  bend: number;
  /** Twist of the upper part about its own axis, in degrees. */
  twist: number;
  /** Muscle bulge on the inner side above the elbow, 0 to 1. Only the curvenet can show it. */
  bulge: number;
};

/**
 * Poses the knots of the curvenet: every knot follows the upper bone by its
 * blend weight, rotating by that fraction of the twist and of the bend, so the
 * rings around the elbow fan out instead of collapsing. Rigging 42 knots this
 * way is cheap; the Profile Mover turns them into the surface.
 *
 * The bulge pushes the knots of the rings above the elbow outwards on the
 * inner side, like a flexing muscle. `offsets` are the animator's manual drags,
 * added last in world space.
 */
export function poseKnots(limb: Limb, pose: LimbPose, offsets: readonly Vec3[]): Vec3[] {
  return limb.knotVertices.map((v, k) => {
    let p = restPoint(limb, v);
    const ring = limb.ringOfKnot(k);

    if (ring >= 0) {
      p = add(p, scale(radial(p), pose.bulge * bulgeProfile(limb.ringHeights[ring]! - limb.elbowHeight) * bulgeSide(p)));
    }

    const w = upperWeight(restPoint(limb, v)[1] - limb.elbowHeight);
    p = rotateAbout(p, [0, 1, 0], radians(pose.twist) * w);
    p = bendAround(p, limb.elbowHeight, radians(pose.bend) * w);
    return add(p, offsets[k] ?? [0, 0, 0]);
  });
}

/**
 * Linear blend skinning of every mesh vertex by the same two bones, for
 * comparison: positions transformed by each bone are averaged, which is what
 * makes a twisted limb collapse into a "candy wrapper" and a bent elbow lose
 * volume. LBS has no way to show the bulge.
 */
export function skinMesh(limb: Limb, pose: LimbPose): Float64Array {
  const out = new Float64Array(limb.positions.length);

  for (let v = 0; v < limb.positions.length / 3; v++) {
    const p = restPoint(limb, v);
    const w = upperWeight(p[1] - limb.elbowHeight);
    const upper = bendAround(rotateAbout(p, [0, 1, 0], radians(pose.twist)), limb.elbowHeight, radians(pose.bend));
    out.set(add(scale(p, 1 - w), scale(upper, w)), v * 3);
  }

  return out;
}

/** Signed volume enclosed by a closed, outward-oriented triangle mesh. */
export function meshVolume(positions: ArrayLike<number>, triangles: Uint32Array) {
  let volume = 0;

  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [triangles[t]! * 3, triangles[t + 1]! * 3, triangles[t + 2]! * 3];
    volume +=
      positions[a]! * (positions[b + 1]! * positions[c + 2]! - positions[b + 2]! * positions[c + 1]!) +
      positions[a + 1]! * (positions[b + 2]! * positions[c]! - positions[b]! * positions[c + 2]!) +
      positions[a + 2]! * (positions[b]! * positions[c + 1]! - positions[b + 1]! * positions[c]!);
  }

  return volume / 6;
}

function restPoint(limb: Limb, v: number): Vec3 {
  return [limb.positions[v * 3]!, limb.positions[v * 3 + 1]!, limb.positions[v * 3 + 2]!];
}

/** Weight of the upper bone: 0 below the elbow, 1 above, smooth over ±0.35. */
function upperWeight(heightAboveElbow: number) {
  const x = Math.min(Math.max((heightAboveElbow + 0.35) / 0.7, 0), 1);
  return x * x * (3 - 2 * x);
}

function bendAround(p: Vec3, elbowHeight: number, angle: number): Vec3 {
  const pivot: Vec3 = [0, elbowHeight, 0];
  return add(rotateAbout(sub(p, pivot), [0, 0, 1], -angle), pivot);
}

function radial(p: Vec3): Vec3 {
  const r = Math.hypot(p[0], p[2]);
  return r > 1e-9 ? [p[0] / r, 0, p[2] / r] : [0, 0, 0];
}

/** How much each ring bulges by its height above the elbow, peaking at 0.38. */
function bulgeProfile(height: number) {
  return 0.16 * Math.exp(-(((height - 0.38) / 0.22) ** 2));
}

/** 1 on the inner (+x) side of the bend, fading to 0 on the outer side. */
function bulgeSide(p: Vec3) {
  const r = Math.hypot(p[0], p[2]);
  return r > 1e-9 ? ((1 + p[0] / r) / 2) ** 2 : 0;
}

const radians = (degrees: number) => (degrees * Math.PI) / 180;
