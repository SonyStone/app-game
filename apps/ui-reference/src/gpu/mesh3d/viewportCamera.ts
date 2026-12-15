import type { ViewOrientation } from '@app-game/solid-view-cube';

/** A world-space position or direction in the Z-up viewport. */
export type Vec3 = readonly [number, number, number];

/** Perspective rows using Grease Pencil's target-to-eye direction and explicit screen-up convention. */
export function createViewportCamera(orientation: ViewOrientation, width: number, height: number) {
  const direction = normalize(orientation.direction);
  const forward = scale(direction, -1);
  const right = normalize(cross(orientation.up, direction));
  const up = cross(direction, right);
  const eye = add([0, 0, 0.15], scale(direction, 7.5));
  const tanHalf = Math.tan((36 * Math.PI) / 360);
  const depthScale = 40 / (40 - 0.1);
  return {
    rows: [
      row(scale(right, height / (width * tanHalf))),
      row(scale(up, 1 / tanHalf)),
      row(scale(forward, depthScale), -0.1 * depthScale),
      row(forward)
    ] as const
  };

  function row(axis: Vec3, offset = 0): [number, number, number, number] {
    return [axis[0], axis[1], axis[2], offset - dot(axis, eye)];
  }
}

/** Dot product of world-space vectors. */
function dot(a: Vec3, b: Vec3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
/** Adds world-space vectors. */
export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
/** Subtracts world-space vectors. */
export function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
/** Scales a vector without changing its input. */
export function scale(a: Vec3, n: number): Vec3 {
  return [a[0] * n, a[1] * n, a[2] * n];
}
/** Right-handed cross product. */
export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
/** Unit vector; the input must be nonzero. */
export function normalize(a: Vec3): Vec3 {
  return scale(a, 1 / Math.hypot(...a));
}
