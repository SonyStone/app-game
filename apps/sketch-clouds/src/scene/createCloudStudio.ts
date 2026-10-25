import { createSignal, type Accessor } from 'solid-js';
import { MAX_CLOUDS } from '../gpu/atlas';
import {
  createRenderer,
  WebGpuUnavailableError,
  type Renderer,
  type RenderProgress,
  type RenderSettings
} from '../gpu/renderer';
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

/** Progress of the image: light paths per voxel, view frames averaged, GPU time per frame and view size. */
export type RenderStats = RenderProgress & { gpuMs: number };

/** Light paths per voxel after which the light cache stops refining until the light changes. */
const MAX_LIGHT_SAMPLES = 1024;

/** Jittered view frames averaged for anti-aliasing once the view holds still. */
const MAX_VIEW_SAMPLES = 32;

/** GPU milliseconds a frame aims for while the light cache refines. */
const FRAME_BUDGET_MS = 12;

/**
 * Largest profile radius in meters, which caps a cloud's height at about 1.3 times it; thicker clouds
 * need many more scattering events per path.
 */
const MAX_PROFILE_RADIUS = 400;

/** Half the on-screen width, in CSS pixels, of the cloud a thin open line grows. */
const STROKE_HALF_WIDTH = 18;

/** Seconds the growth wave takes to run from a fresh cloud's outline to its middle. */
const GROW_SECONDS = 0.7;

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
  const [stats, setStats] = createSignal<RenderStats>({
    lightSamples: 0,
    viewSamples: 0,
    gpuMs: 0,
    width: 0,
    height: 0
  });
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
        let lastLightKey = '';
        let lastViewKey = '';
        let pending = false;
        let gpuMs = 8;
        let lightPaths = 1;
        let progress = { lightSamples: 0, viewSamples: 0, width: 0, height: 0 };
        let lastStats = 0;

        const tick = (now: number) => {
          if (disposed) {
            return;
          }

          raf = requestAnimationFrame(tick);
          advanceTransition(now);
          const time = now / 1000;
          const growing = clouds.filter((cloud) => !cloud.grown);
          for (const cloud of growing) {
            // The wave runs in from the outline at a steady pace and reaches the middle on time.
            const progress = (time - cloud.bornAt) / GROW_SECONDS;
            cloud.grown = progress >= 1;
            gpu.bake(cloud, cloud.grown ? Infinity : cloud.shape.field.deepest * progress);
          }

          const current = frame();
          const { resolution, ...light } = settings();
          const lightKey = JSON.stringify([version, light]);
          const viewKey = JSON.stringify([
            current.position,
            current.forward,
            current.width,
            current.height,
            resolution
          ]);
          const lightReset = lightKey !== lastLightKey || growing.length > 0;
          const viewChanged = viewKey !== lastViewKey;
          lastLightKey = lightKey;
          lastViewKey = viewKey;

          updateOverlay(current);
          const lightDone = !lightReset && progress.lightSamples >= MAX_LIGHT_SAMPLES;
          const viewDone = !viewChanged && progress.viewSamples >= MAX_VIEW_SAMPLES;
          if (pending || (lightDone && viewDone)) {
            if (lightDone && now - lastStats > 250) {
              lastStats = now;
              setStats({ ...progress, gpuMs });
            }

            return;
          }

          // Camera moves only re-march the view; the light cache keeps refining underneath.
          const paths = lightDone ? 0 : lightPaths;
          pending = true;
          progress = gpu.render({
            frame: current,
            clouds,
            settings: settings(),
            lightReset,
            lightPaths: paths,
            viewReset: viewChanged || lightReset,
            viewHistory: paths > 0 ? 4 : MAX_VIEW_SAMPLES,
            traceView: true
          });
          gpu.idle().then(() => {
            pending = false;
            const measured = gpu.gpuMilliseconds();
            if (measured !== undefined) {
              gpuMs = gpuMs * 0.7 + measured * 0.3;
            }

            if (measured !== undefined && paths > 0) {
              // Grow or shrink the paths per voxel to keep a frame near the budget.
              lightPaths = Math.max(
                1,
                Math.min(16, Math.round(lightPaths * (FRAME_BUDGET_MS / Math.max(gpuMs, 0.5)) ** 0.5))
              );
            }
          });

          if (now - lastStats > 250 || lightDone) {
            lastStats = now;
            setStats({ ...progress, gpuMs });
          }
        };
        return tick;
      }
    },

    /** Fills the stroke drawn on screen, closed back to its start, with a cloud; see `shapeFromStroke`. */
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
      const centroid = world[Math.floor(world.length / 2)];
      const mpp = metersPerPixel(current, Math.max(1, dot(sub(centroid, current.position), current.forward)));
      // A thin line grows a cloud about this wide on screen; enclosed areas fill out to their outline.
      const thickness = STROKE_HALF_WIDTH * mpp;
      // Seeds follow the drawing order, so the same strokes always grow the same clouds.
      const seed = Math.imul(nextId, 0x9e3779b1) >>> 0;
      const { shape, origin } = shapeFromStroke(world, plane, current.right, thickness, seed, MAX_PROFILE_RADIUS);
      const cloud = createCloud(nextId++, shape, origin, current.right, performance.now() / 1000);
      if (renderer.bake(cloud, 0)) {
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
