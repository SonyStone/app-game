/** A 3D vector as a plain tuple, so math stays allocation-light and testable. */
export type Vec3 = [number, number, number];

/** A 3×3 matrix stored row-major in 9 numbers. */
export type Mat3 = Float64Array;

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];

export const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** Returns `a` scaled to unit length, or `a` unchanged when it is (nearly) zero. */
export function normalize(a: Vec3): Vec3 {
  const l = length(a);
  return l > 1e-12 ? scale(a, 1 / l) : a;
}

/** Rotates `v` about the unit axis `axis` by `angle` radians (Rodrigues). */
export function rotateAbout(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = cross(axis, v);
  const d = dot(axis, v) * (1 - c);
  return [v[0] * c + k[0] * s + axis[0] * d, v[1] * c + k[1] * s + axis[1] * d, v[2] * c + k[2] * s + axis[2] * d];
}

/**
 * Applies the smallest rotation that takes unit vector `from` to unit vector
 * `to` onto `v`. Used for parallel transport of normals along a polyline.
 */
export function transport(v: Vec3, from: Vec3, to: Vec3): Vec3 {
  const axis = cross(from, to);
  const s = length(axis);
  const c = dot(from, to);

  if (s < 1e-12) {
    return v;
  }

  return rotateAbout(v, scale(axis, 1 / s), Math.atan2(s, c));
}

/** Adds `weight · (a ⊗ b)` to the row-major 3×3 matrix `out`. */
export function addOuter(out: Mat3, a: Vec3, b: Vec3, weight: number) {
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c]! += weight * a[r]! * b[c]!;
    }
  }
}

/** Multiplies the row-major 3×3 matrix `m` by vector `v`. */
export function mulMat3(m: ArrayLike<number>, v: Vec3, offset = 0): Vec3 {
  return [
    m[offset]! * v[0] + m[offset + 1]! * v[1] + m[offset + 2]! * v[2],
    m[offset + 3]! * v[0] + m[offset + 4]! * v[1] + m[offset + 5]! * v[2],
    m[offset + 6]! * v[0] + m[offset + 7]! * v[1] + m[offset + 8]! * v[2]
  ];
}
