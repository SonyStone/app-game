import type { Point, Ray, Vec3 } from './createGizmoDrag';

/**
 * The demo's fixed perspective camera, Z up, looking at the box from the front right and above. `project` and `rayAt`
 * map between world space and CSS pixels of a `width` × `height` viewport, and `rows` are the same projection as the
 * four rows of a clip-space matrix, for the GPU; all three agree, so a handle drawn on the GPU is where its hit target is.
 * `azimuthDegrees` defaults to Grease Pencil’s −58° view; Max uses 45° to match its manual diagram.
 */
export function createGizmoCamera(width: number, height: number, azimuthDegrees = -58) {
  const azimuth = (azimuthDegrees * Math.PI) / 180;
  const eye: Vec3 = [
    target[0] + distance * Math.cos(elevation) * Math.cos(azimuth),
    target[1] + distance * Math.cos(elevation) * Math.sin(azimuth),
    target[2] + distance * Math.sin(elevation)
  ];
  const forward = normalize(subtract(target, eye));
  const right = normalize(cross(forward, [0, 0, 1]));
  const up = cross(right, forward);
  const tanHalf = Math.tan(fieldOfView / 2);
  const aspect = width / height;
  const depthScale = far / (far - near);

  return {
    eye,
    right,
    up,
    forward,
    unitsAt: (point: Vec3) => (2 * dot(subtract(point, eye), forward) * tanHalf) / height,
    project(point: Vec3): Point {
      const view = subtract(point, eye);
      const depth = dot(view, forward);
      return {
        x: ((dot(view, right) / (depth * tanHalf * aspect) + 1) / 2) * width,
        y: ((1 - dot(view, up) / (depth * tanHalf)) / 2) * height
      };
    },
    rayAt(point: Point): Ray {
      const x = ((point.x / width) * 2 - 1) * tanHalf * aspect;
      const y = (1 - (point.y / height) * 2) * tanHalf;
      return { origin: eye, direction: add(forward, add(scale(right, x), scale(up, y))) };
    },
    rows: [
      row(scale(right, 1 / (tanHalf * aspect))),
      row(scale(up, 1 / tanHalf)),
      row(scale(forward, depthScale), -near * depthScale),
      row(forward)
    ] as const
  };

  /** A clip-space row for world points: `axis · (point − eye) + offset`. */
  function row(axis: Vec3, offset = 0): [number, number, number, number] {
    return [axis[0], axis[1], axis[2], offset - dot(axis, eye)];
  }
}

const target: Vec3 = [0, 0, 0.1];
const distance = 6.4;
const elevation = (27 * Math.PI) / 180;
const fieldOfView = (36 * Math.PI) / 180;
const near = 0.1;
const far = 40;

export function dot(a: Vec3, b: Vec3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale(a: Vec3, n: number): Vec3 {
  return [a[0] * n, a[1] * n, a[2] * n];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function normalize(a: Vec3): Vec3 {
  return scale(a, 1 / Math.hypot(...a));
}
