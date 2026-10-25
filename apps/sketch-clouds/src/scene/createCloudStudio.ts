import { createSignal, type Accessor } from 'solid-js';
import { MAX_CLOUDS } from '../gpu/atlas';
import { createRenderer, WebGpuUnavailableError, type Renderer, type RenderSettings } from '../gpu/renderer';
import {
  cameraFrame,
  CLOUD_ALTITUDE,
  createInitialCamera,
  metersPerPixel,
  mixCameras,
  orbit,
  pan,
  rayDirection,
  VIEW_PRESETS,
  zoom,
  type CameraFrame,
  type OrbitCamera,
  type ViewPreset
} from './camera';
import {
  beginMove,
  beginStretch,
  cloudFrame,
  createCloud,
  pickCloud,
  type Cloud,
  type CloudFrame,
  type FrameHandle
} from './cloud';
import { shapeFromStroke, type StrokePlane } from './cloudShape';
import { addScaled, dot, length, normalize, sub, type Vec3 } from './vec3';

/** A pointer position in CSS pixels relative to the viewport element. */
export type ScreenPoint = { x: number; y: number };

/** Progress of the image: accumulated samples and GPU milliseconds per sample. */
export type RenderStats = { samples: number; msPerSample: number; width: number; height: number };

/** Samples after which tracing stops until the scene changes. */
const MAX_SAMPLES = 2048;

/** Largest main puff radius in meters; thicker clouds need many more scattering events per path. */
const MAX_PUFF_RADIUS = 320;

/** Seconds a fresh cloud takes to grow to full density. */
const GROW_SECONDS = 0.9;

/**
 * The cloud sketching session: owns the clouds, the orbit camera, selection and the render loop.
 * Interaction state is plain mutable data read by the frame loop; the returned accessors mirror
 * what the overlay and panels show. `viewport` gives the canvas size in CSS pixels. Call `start` with
 * the mounted canvas; it returns the disposer for the GPU device and the loop.
 */
export function createCloudStudio(
  settings: Accessor<RenderSettings>,
  viewport: Accessor<{ width: number; height: number }>
) {
  const clouds: Cloud[] = [];
  let camera = createInitialCamera();
  let transition: { from: OrbitCamera; to: OrbitCamera; start: number } | undefined;
  let selectedId: number | undefined;
  let version = 0;
  let nextId = 1;
  let renderer: Renderer | undefined;

  const [failure, setFailure] = createSignal<string>();
  const [selection, setSelection] = createSignal<CloudFrame | undefined>(undefined, { equals: sameFrame });
  const [stats, setStats] = createSignal<RenderStats>({ samples: 0, msPerSample: 0, width: 0, height: 0 });
  const [view, setView] = createSignal<ViewPreset>('side');
  const [notice, setNotice] = createSignal<string>();

  const frame = () => cameraFrame(camera, viewport().width, viewport().height);
  const selected = () => clouds.find((cloud) => cloud.id === selectedId);
  const changed = () => {
    version++;
  };

  return {
    /** Why the renderer could not start, worded for the user; `undefined` while starting or running. */
    failure,
    /** The selected cloud's frame on screen, updated every frame while the view moves. */
    selection,
    /** Accumulation progress, refreshed a few times a second. */
    stats,
    /** The preset the current camera is closest to. */
    view,
    /** A short message about the last refused action, such as a full atlas. */
    notice,

    start(canvas: HTMLCanvasElement) {
      let disposed = false;
      let raf = 0;

      createRenderer(canvas).then(
        (created) => {
          if (disposed) {
            created.destroy();
            return;
          }

          renderer = created;
          raf = requestAnimationFrame(loop(created));
        },
        (error: unknown) => {
          const message =
            error instanceof WebGpuUnavailableError
              ? error.message
              : `WebGPU failed to start: ${error instanceof Error ? error.message : String(error)}`;
          setFailure(message);
        }
      );

      return () => {
        disposed = true;
        cancelAnimationFrame(raf);
        renderer?.destroy();
        renderer = undefined;
      };

      function loop(gpu: Renderer) {
        let lastKey = '';
        let lastChange = 0;
        let pending = false;
        let msPerSample = 8;
        let samples = 0;
        let lastStats = 0;

        const tick = (now: number) => {
          if (disposed) {
            return;
          }

          raf = requestAnimationFrame(tick);
          advanceTransition(now);
          const time = now / 1000;
          const grow = clouds.map((cloud) => smoothstep(Math.min(1, (time - cloud.bornAt) / GROW_SECONDS)));
          const current = frame();
          const key = sceneKey(current, settings());
          const growing = grow.some((value) => value < 1);
          const reset = key !== lastKey || growing;
          if (reset) {
            lastKey = key;
            lastChange = now;
          }

          updateOverlay(current);
          if (pending || (!reset && samples >= MAX_SAMPLES)) {
            return;
          }

          // Coarse samples while things move, then full resolution and as many samples as fit a frame.
          const moving = now - lastChange < 180;
          const passes = moving ? 1 : Math.max(1, Math.min(8, Math.floor(14 / msPerSample)));
          const submitted = performance.now();
          pending = true;
          samples = gpu.render({
            frame: current,
            clouds,
            grow,
            settings: settings(),
            interactiveScale: moving ? 0.5 : 1,
            reset,
            passes
          });
          gpu.idle().then(() => {
            pending = false;
            const measured = gpu.gpuMsPerSample() ?? (performance.now() - submitted) / passes;
            msPerSample = msPerSample * 0.8 + measured * 0.2;
          });

          if (now - lastStats > 250 || samples >= MAX_SAMPLES) {
            lastStats = now;
            const scale = settings().resolution * (moving ? 0.5 : 1);
            setStats({
              samples,
              msPerSample,
              width: Math.round(current.width * scale),
              height: Math.round(current.height * scale)
            });
          }
        };
        return tick;
      }

      /** The version, camera and settings as one string: any difference restarts accumulation. */
      function sceneKey(current: CameraFrame, renderSettings: RenderSettings) {
        return JSON.stringify([
          version,
          current.position,
          current.forward,
          current.width,
          current.height,
          renderSettings
        ]);
      }
    },

    /** Grows a cloud from a stroke drawn on screen; strokes too short to read as a line are ignored. */
    addStroke(points: ScreenPoint[]) {
      if (!renderer || points.length < 2) {
        return;
      }

      if (clouds.length >= MAX_CLOUDS) {
        setNotice(`Up to ${MAX_CLOUDS} clouds: delete one to draw another.`);
        return;
      }

      const current = frame();
      const { plane, world } = strokeToWorld(current, points, camera.distance);
      const screenLength = points
        .slice(1)
        .reduce((sum, point, i) => sum + Math.hypot(point.x - points[i].x, point.y - points[i].y), 0);
      const centroid = world[Math.floor(world.length / 2)];
      const mpp = metersPerPixel(current, Math.max(1, dot(sub(centroid, current.position), current.forward)));
      // Puff size follows the stroke on screen; the meter cap keeps clouds cumulus-sized when drawn from far away.
      const radius = Math.min(MAX_PUFF_RADIUS, Math.min(60, Math.max(22, screenLength * 0.15)) * mpp);
      // Seeds follow the drawing order, so the same strokes always grow the same clouds.
      const seed = Math.imul(nextId, 0x9e3779b1) >>> 0;
      const { shape, origin } = shapeFromStroke(world, plane, current.right, radius, seed);
      const cloud = createCloud(nextId++, shape, origin, current.right, performance.now() / 1000);
      if (renderer.bake(cloud)) {
        clouds.push(cloud);
        setNotice(undefined);
        changed();
      }
    },

    /** Selects the cloud under the point, or clears the selection when there is none. */
    pick(point: ScreenPoint) {
      selectedId = pickCloud(clouds, frame(), point.x, point.y)?.id;
      updateOverlay(frame());
    },

    /** Whether the point lies inside the selected cloud's frame, where a drag moves the cloud. */
    insideSelection(point: ScreenPoint) {
      const rect = selection();
      return (
        !!rect &&
        point.x >= rect.left &&
        point.x <= rect.left + rect.width &&
        point.y >= rect.top &&
        point.y <= rect.top + rect.height
      );
    },

    /** Starts stretching the selected cloud by a frame handle; see `beginStretch`. */
    beginStretch(handle: FrameHandle) {
      const cloud = selected();
      if (!cloud) {
        return undefined;
      }

      const apply = beginStretch(cloud, frame(), handle);
      return (dx: number, dy: number, keepAspect: boolean) => {
        apply(dx, dy, keepAspect);
        changed();
      };
    },

    /** Starts moving the selected cloud in the screen plane. */
    beginMove() {
      const cloud = selected();
      if (!cloud) {
        return undefined;
      }

      const apply = beginMove(cloud, frame());
      return (dx: number, dy: number) => {
        apply(dx, dy);
        changed();
      };
    },

    deleteSelected() {
      const index = clouds.findIndex((cloud) => cloud.id === selectedId);
      if (index >= 0) {
        renderer?.release(clouds[index].id);
        clouds.splice(index, 1);
        selectedId = undefined;
        changed();
        updateOverlay(frame());
      }
    },

    clear() {
      for (const cloud of clouds) {
        renderer?.release(cloud.id);
      }

      clouds.length = 0;
      selectedId = undefined;
      changed();
      updateOverlay(frame());
    },

    deselect() {
      selectedId = undefined;
      updateOverlay(frame());
    },

    orbit(dx: number, dy: number) {
      transition = undefined;
      orbit(camera, dx, dy);
    },

    pan(dx: number, dy: number) {
      transition = undefined;
      pan(camera, frame(), dx, dy);
    },

    zoom(factor: number) {
      transition = undefined;
      zoom(camera, factor);
    },

    /** Glides the camera to a preset, keeping its target and heading. */
    showView(preset: ViewPreset) {
      const to = {
        ...camera,
        ...VIEW_PRESETS[preset],
        target: [camera.target[0], CLOUD_ALTITUDE, camera.target[2]] as Vec3
      };
      transition = { from: { ...camera }, to, start: performance.now() };
    }
  };

  function advanceTransition(now: number) {
    if (!transition) {
      return;
    }

    const t = Math.min(1, (now - transition.start) / 700);
    camera = mixCameras(transition.from, transition.to, smoothstep(t));
    if (t >= 1) {
      transition = undefined;
    }
  }

  function updateOverlay(current: CameraFrame) {
    const cloud = selected();
    setSelection(cloud ? cloudFrame(cloud, current) : undefined);
    setView(camera.pitch < -Math.PI / 4.5 ? 'top' : 'side');
  }
}

/** The studio returned by `createCloudStudio`. */
export type CloudStudio = ReturnType<typeof createCloudStudio>;

/**
 * Lays a screen stroke into the world. Seen from above it lands on the cloud layer; from the side,
 * or when the layer is out of reach, on an upright plane through the orbit target facing the camera.
 */
function strokeToWorld(
  frame: CameraFrame,
  points: ScreenPoint[],
  targetDistance: number
): { plane: StrokePlane; world: Vec3[] } {
  const rays = points.map((point) => rayDirection(frame, point.x, point.y));
  const fromAbove = frame.forward[1] < -0.64 && frame.position[1] > CLOUD_ALTITUDE + 100;
  if (fromAbove && rays.every((ray) => ray[1] < -0.05)) {
    const world = rays.map((ray) => addScaled(frame.position, ray, (CLOUD_ALTITUDE - frame.position[1]) / ray[1]));
    return { plane: 'ground', world };
  }

  const normal = normalize([frame.forward[0], 0, frame.forward[2]]);
  const facing: Vec3 = length(normal) > 0 ? normal : [frame.up[0], 0, frame.up[2]];
  const target = addScaled(frame.position, frame.forward, targetDistance);
  const world = rays.map((ray) => {
    const t = dot(sub(target, frame.position), facing) / Math.max(1e-3, dot(ray, facing));
    const point = addScaled(frame.position, ray, t);
    return [point[0], Math.max(200, point[1]), point[2]] as Vec3;
  });
  return { plane: 'wall', world };
}

function sameFrame(a: CloudFrame | undefined, b: CloudFrame | undefined) {
  if (!a || !b) {
    return a === b;
  }

  return (
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height &&
    a.metersWide === b.metersWide &&
    a.metersHigh === b.metersHigh
  );
}

function smoothstep(t: number) {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}
