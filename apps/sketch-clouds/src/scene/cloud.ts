import { metersPerPixel, project, rayDirection, type CameraFrame } from './camera';
import { cloudDepth, stretchShape, type CloudShape } from './cloudShape';
import {
  add,
  addScaled,
  dot,
  invertMat3,
  mat3FromColumns,
  mulMat3,
  mulMat3Vec,
  scale,
  sub,
  type Mat3,
  type Vec3
} from './vec3';

/**
 * One cloud in the scene. Its volume is baked while it grows and once more after each stretch;
 * moving and stretching change `center` and `basis`, which map local meters to the world:
 * `world = center + basis · local`.
 */
export type Cloud = {
  id: number;
  shape: CloudShape;
  center: Vec3;
  basis: Mat3;
  /** The basis without any stretch: the cloud's upright turn around the vertical axis. */
  rotation: Mat3;
  /** Seconds since page load when the cloud was created; times its growth. */
  bornAt: number;
  /** How far the cloud has condensed, from 0 when drawn to 1 once its final volume is baked. */
  growth: number;
};

/** A cloud with an upright, unscaled basis whose local x axis is `right`. */
export function createCloud(id: number, shape: CloudShape, center: Vec3, right: Vec3, bornAt: number): Cloud {
  const basis = mat3FromColumns(right, [0, 1, 0], [-right[2], 0, right[0]]);
  return { id, shape, center, basis, rotation: basis, bornAt, growth: 0 };
}

/** The matrix taking points of the baked volume's unit cube to world offsets from `center`. */
export function volumeToWorld(cloud: Cloud): Mat3 {
  const [hx, hy, hz] = cloud.shape.halfExtent;
  return mulMat3(cloud.basis, [hx, 0, 0, 0, hy, 0, 0, 0, hz]);
}

/** The matrix taking world offsets from `center` into the unit cube of the baked volume. */
export function worldToVolume(cloud: Cloud): Mat3 {
  return invertMat3(volumeToWorld(cloud));
}

/** The eight corners of the cloud's tight bounds in world space. */
export function tightCorners(cloud: Cloud): Vec3[] {
  const { tightMin: min, tightMax: max } = cloud.shape;
  return [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
    add(
      cloud.center,
      mulMat3Vec(cloud.basis, [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]])
    )
  );
}

/** The selection frame of a cloud: its screen rectangle in CSS pixels and its size in meters. */
export type CloudFrame = {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Extent along the screen's horizontal and vertical directions, in meters. */
  metersWide: number;
  metersHigh: number;
};

/** Where the cloud's tight bounds land on screen; `undefined` when any corner is behind the camera. */
export function cloudFrame(cloud: Cloud, frame: CameraFrame): CloudFrame | undefined {
  const corners = tightCorners(cloud);
  const points = corners.map((corner) => project(frame, corner));
  if (points.some((point) => point.depth <= 1)) {
    return undefined;
  }

  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return {
    left,
    top,
    width: Math.max(...xs) - left,
    height: Math.max(...ys) - top,
    metersWide: spread(corners, frame.right),
    metersHigh: spread(corners, frame.up)
  };
}

/** The smallest a stretched frame gets on screen, in CSS pixels. */
const MIN_FRAME_PIXELS = 12;

/** A side or corner of the selection frame: `x` is −1 left, 1 right; `y` is −1 top, 1 bottom; 0 leaves an axis alone. */
export type FrameHandle = { x: -1 | 0 | 1; y: -1 | 0 | 1 };

/**
 * Starts stretching the cloud in the screen plane by dragging `handle`; the opposite side stays put.
 * The returned function applies a pointer offset of `dx, dy` CSS pixels from the drag start;
 * `keepAspect` scales both screen axes by the larger factor.
 */
export function beginStretch(cloud: Cloud, frame: CameraFrame, handle: FrameHandle) {
  const startCenter = cloud.center;
  const startBasis = cloud.basis;
  const corners = tightCorners(cloud).map((corner) => sub(corner, startCenter));
  const along = (axis: Vec3) => corners.map((corner) => dot(corner, axis));
  const rs = along(frame.right);
  const us = along(frame.up);
  const [rMin, rMax, uMin, uMax] = [Math.min(...rs), Math.max(...rs), Math.min(...us), Math.max(...us)];
  const anchor = addScaled(
    addScaled(startCenter, frame.right, handle.x > 0 ? rMin : rMax),
    frame.up,
    handle.y > 0 ? uMax : uMin
  );
  // Scaling by the ratio of on-screen sizes keeps the dragged edge under the pointer.
  const start = cloudFrame(cloud, frame);
  const width = Math.max(1, start?.width ?? 1);
  const height = Math.max(1, start?.height ?? 1);

  return (dx: number, dy: number, keepAspect: boolean) => {
    let sx = handle.x === 0 ? 1 : Math.max(MIN_FRAME_PIXELS, width + handle.x * dx) / width;
    let sy = handle.y === 0 ? 1 : Math.max(MIN_FRAME_PIXELS, height + handle.y * dy) / height;
    if (keepAspect) {
      const uniform = handle.x === 0 ? sy : handle.y === 0 ? sx : Math.max(sx, sy);
      sx = uniform;
      sy = uniform;
    }

    const stretch = screenStretch(frame, sx, sy);
    cloud.basis = mulMat3(stretch, startBasis);
    cloud.center = add(anchor, mulMat3Vec(stretch, sub(startCenter, anchor)));
  };
}

/**
 * Folds the cloud's stretch into its shape (`stretchShape`), so its basis is a plain rotation
 * again and a new bake gives voxels of the usual size. The cloud looks the same; returns whether
 * there was a stretch to fold.
 */
export function settleStretch(cloud: Cloud) {
  const toShape = mulMat3(invertMat3(cloud.basis), cloud.rotation);
  if (toShape.every((value, i) => Math.abs(value - (i % 4 === 0 ? 1 : 0)) < 1e-6)) {
    return false;
  }

  cloud.shape = stretchShape(cloud.shape, toShape);
  cloud.basis = cloud.rotation;
  return true;
}

/** Starts moving the cloud in the screen plane; the returned function takes the pointer offset in CSS pixels. */
export function beginMove(cloud: Cloud, frame: CameraFrame) {
  const startCenter = cloud.center;
  const mpp = metersPerPixel(frame, dot(sub(startCenter, frame.position), frame.forward));
  return (dx: number, dy: number) => {
    const moved = addScaled(addScaled(startCenter, frame.right, dx * mpp), frame.up, -dy * mpp);
    // Keep the base above the ground.
    const lowest = Math.min(...tightCorners({ ...cloud, center: moved }).map((corner) => corner[1]));
    cloud.center = lowest < 50 ? add(moved, [0, 50 - lowest, 0]) : moved;
  };
}

/** The nearest cloud under the CSS pixel `(x, y)`, tested against its smooth body; `undefined` when none. */
export function pickCloud(clouds: readonly Cloud[], frame: CameraFrame, x: number, y: number) {
  const direction = rayDirection(frame, x, y);
  let best: { cloud: Cloud; distance: number } | undefined;
  for (const cloud of clouds) {
    const distance = hitDistance(cloud, frame.position, direction);
    if (distance !== undefined && (!best || distance < best.distance)) {
      best = { cloud, distance };
    }
  }

  return best?.cloud;
}

/** Marches the ray through the cloud's tight box and returns the first distance inside its body. */
function hitDistance(cloud: Cloud, origin: Vec3, direction: Vec3) {
  const inverse = invertMat3(cloud.basis);
  const o = mulMat3Vec(inverse, sub(origin, cloud.center));
  const d = mulMat3Vec(inverse, direction);
  let near = 0;
  let far = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const a = (cloud.shape.tightMin[axis] - o[axis]) / d[axis];
    const b = (cloud.shape.tightMax[axis] - o[axis]) / d[axis];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }

  if (!(near < far)) {
    return undefined;
  }

  const steps = 96;
  for (let i = 0; i <= steps; i++) {
    const t = near + ((far - near) * i) / steps;
    if (cloudDepth(cloud.shape, addScaled(o, d, t)) > 0) {
      return t;
    }
  }

  return undefined;
}

/** Width of the points measured along `axis`. */
function spread(points: Vec3[], axis: Vec3) {
  const values = points.map((point) => dot(point, axis));
  return Math.max(...values) - Math.min(...values);
}

/** `I + (sx − 1)·r rᵀ + (sy − 1)·u uᵀ`: scales along the screen's right and up directions. */
function screenStretch(frame: CameraFrame, sx: number, sy: number): Mat3 {
  const column = (axis: number): Vec3 => {
    const unit: Vec3 = [0, 0, 0];
    unit[axis] = 1;
    return add(add(unit, scale(frame.right, (sx - 1) * frame.right[axis])), scale(frame.up, (sy - 1) * frame.up[axis]));
  };
  return mat3FromColumns(column(0), column(1), column(2));
}
