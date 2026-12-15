import { add, addScaled, cross, dot, normalize, scale, sub, type Vec3 } from './vec3';

/**
 * An orbit camera around `target`. Angles are in radians: `yaw` turns around the vertical axis
 * (0 looks toward −z), `pitch` tilts the view (negative looks down), `distance` is in meters.
 */
export type OrbitCamera = {
  target: Vec3;
  yaw: number;
  pitch: number;
  distance: number;
};

/** The vertical field of view of every view. */
export const FOV_Y = (45 * Math.PI) / 180;

/** The altitude of the cloud layer that strokes drawn from above land on, in meters. */
export const CLOUD_ALTITUDE = 1500;

/** The two framings the toolbar offers: at the horizon beside the clouds, and looking down on them. */
export type ViewPreset = 'side' | 'top';

/** Where each preset puts the camera; the target keeps its horizontal position. */
export const VIEW_PRESETS: Record<ViewPreset, Pick<OrbitCamera, 'pitch' | 'distance'>> = {
  side: { pitch: (-4 * Math.PI) / 180, distance: 3500 },
  top: { pitch: (-80 * Math.PI) / 180, distance: 7500 }
};

/** The camera a fresh scene starts with: the side view at the cloud layer. */
export function createInitialCamera(): OrbitCamera {
  return { target: [0, CLOUD_ALTITUDE, 0], yaw: 0, ...VIEW_PRESETS.side };
}

/** The camera position and orthonormal basis; `up` is the screen's up direction. */
export type CameraFrame = {
  position: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  tanHalfFov: number;
  aspect: number;
  /** Viewport size in CSS pixels. */
  width: number;
  height: number;
};

/** Resolves the orbit parameters into a camera frame for a viewport of `width × height` CSS pixels. */
export function cameraFrame(camera: OrbitCamera, width: number, height: number): CameraFrame {
  const cp = Math.cos(camera.pitch);
  const forward: Vec3 = [Math.sin(camera.yaw) * cp, Math.sin(camera.pitch), -Math.cos(camera.yaw) * cp];
  // Taking `right` from the yaw keeps it valid when looking straight down.
  const right: Vec3 = [Math.cos(camera.yaw), 0, Math.sin(camera.yaw)];
  const up = cross(right, forward);
  return {
    position: addScaled(camera.target, forward, -camera.distance),
    forward,
    right,
    up,
    tanHalfFov: Math.tan(FOV_Y / 2),
    aspect: width / Math.max(1, height),
    width,
    height
  };
}

/** The world-space direction of the ray through the CSS pixel `(x, y)`. */
export function rayDirection(frame: CameraFrame, x: number, y: number): Vec3 {
  const nx = ((x / frame.width) * 2 - 1) * frame.tanHalfFov * frame.aspect;
  const ny = (1 - (y / frame.height) * 2) * frame.tanHalfFov;
  return normalize(add(add(frame.forward, scale(frame.right, nx)), scale(frame.up, ny)));
}

/** A projected point: CSS pixel position and view depth in meters; `depth <= 0` is behind the camera. */
export type ScreenPoint = { x: number; y: number; depth: number };

export function project(frame: CameraFrame, point: Vec3): ScreenPoint {
  const v = sub(point, frame.position);
  const depth = dot(v, frame.forward);
  const safe = Math.max(depth, 1e-3);
  const nx = dot(v, frame.right) / (safe * frame.tanHalfFov * frame.aspect);
  const ny = dot(v, frame.up) / (safe * frame.tanHalfFov);
  return { x: ((nx + 1) / 2) * frame.width, y: ((1 - ny) / 2) * frame.height, depth };
}

/** How many meters one CSS pixel spans at view depth `depth`. */
export function metersPerPixel(frame: CameraFrame, depth: number) {
  return (2 * depth * frame.tanHalfFov) / frame.height;
}

/** Turns the camera around its target by a drag of `dx, dy` CSS pixels. */
export function orbit(camera: OrbitCamera, dx: number, dy: number) {
  camera.yaw += dx * 0.005;
  camera.pitch = clampPitch(camera.pitch - dy * 0.005);
  keepAboveGround(camera);
}

/** Moves the target in the screen plane so the scene follows a drag of `dx, dy` CSS pixels. */
export function pan(camera: OrbitCamera, frame: CameraFrame, dx: number, dy: number) {
  const mpp = metersPerPixel(frame, camera.distance);
  camera.target = addScaled(addScaled(camera.target, frame.right, -dx * mpp), frame.up, dy * mpp);
  camera.target[1] = Math.max(camera.target[1], 100);
  keepAboveGround(camera);
}

/** Scales the orbit distance by `factor`, within the range where clouds stay readable. */
export function zoom(camera: OrbitCamera, factor: number) {
  camera.distance = Math.min(60000, Math.max(600, camera.distance * factor));
  keepAboveGround(camera);
}

/** Linear blend of two cameras for preset transitions; `t` runs from 0 to 1. */
export function mixCameras(a: OrbitCamera, b: OrbitCamera, t: number): OrbitCamera {
  const mix = (x: number, y: number) => x + (y - x) * t;
  return {
    target: [mix(a.target[0], b.target[0]), mix(a.target[1], b.target[1]), mix(a.target[2], b.target[2])],
    yaw: mix(a.yaw, b.yaw),
    pitch: mix(a.pitch, b.pitch),
    distance: mix(a.distance, b.distance)
  };
}

function clampPitch(pitch: number) {
  return Math.min((30 * Math.PI) / 180, Math.max((-89.5 * Math.PI) / 180, pitch));
}

/** Raises the pitch until the camera is at least 20 m above the ground plane. */
function keepAboveGround(camera: OrbitCamera) {
  const minPitch = Math.asin(Math.min(1, (camera.target[1] - 20) / camera.distance));
  camera.pitch = Math.min(camera.pitch, minPitch);
}
