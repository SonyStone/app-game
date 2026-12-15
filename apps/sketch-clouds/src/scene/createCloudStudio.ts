import { createSignal, type Accessor } from 'solid-js';
import { MAX_CLOUDS } from '../gpu/atlas';
import {
  createRenderer,
  MAX_LIGHT_SAMPLES,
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
  project,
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
  settleStretch,
  type Cloud,
  type CloudFrame,
  type FrameHandle
} from './cloud';
import { shapeFromStroke, type StrokePlane } from './cloudShape';
import { addScaled, dot, length, normalize, sub, type Vec3 } from './vec3';

/** A pointer position in CSS pixels relative to the viewport element. */
export type ScreenPoint = { x: number; y: number };

/**
 * Progress of the image: light paths per voxel, view frames averaged and view size, with GPU
 * milliseconds per frame spent on the light cache, the view and, while clouds grow, their bakes.
 */
export type RenderStats = RenderProgress & { lightMs: number; viewMs: number; bakeMs?: number };

/** Jittered view frames averaged for anti-aliasing once the view holds still. */
const MAX_VIEW_SAMPLES = 32;

/**
 * Milliseconds from submitting a frame to the GPU finishing it that the light work aims for, which
 * leaves room for 60 frames per second. GPU timestamps would be the natural measure, but on some
 * GPUs they overstate passes several times while the GPU idles at a low clock.
 */
const FRAME_BUDGET_MS = 13;

/** Fewest light paths per voxel per frame: the light then refines a sliver of the voxels at a time. */
const MIN_LIGHT_PATHS = 1 / 64;

/**
 * Light paths per voxel per frame that moving frames keep before they lower the resolution: a
 * growing cloud counts as moving and needs its light, or it shows voxel-sized noise.
 */
const MOVING_LIGHT_FLOOR = 0.25;

/** Lowest share of the chosen view resolution used while the camera or a cloud moves and frames run late. */
const MIN_MOTION_SCALE = 0.4;

/** While only the light refines, the view is marched on every this many frames and the light gets the rest. */
const STILL_VIEW_INTERVAL = 4;

/** Frames without a change before the scene counts as still again, so pauses within a drag stay smooth. */
const SETTLE_FRAMES = 8;

/**
 * Largest thermal radius in meters. It caps how wide a tower stands and, through the towers' aspect,
 * how tall and deep a cloud grows; thicker clouds need many more scattering events per path.
 */
const MAX_TOWER_RADIUS = 400;

/** Half the on-screen width, in CSS pixels, of the cloud a thin open line grows. */
const STROKE_HALF_WIDTH = 18;

/** Seconds a fresh cloud takes to condense, from the first wisps at its outline to its full middle. */
const GROW_SECONDS = 1;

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
    lightMs: 0,
    viewMs: 0,
    width: 0,
    height: 0
  });
  const [view, setView] = createSignal<ViewPreset>('side');
  const [notice, setNotice] = createSignal<string>();
  const [debug, setDebug] = createSignal(false);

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
    /** Whether the generation debug view replaces the clouds; see `RenderInput.debug`. */
    debug,
    setDebug,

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
        let lastSettingsKey = '';
        let lastVersion = -1;
        let lastViewKey = '';
        let pending = false;
        let lightMs = 0;
        let viewMs = 0;
        let bakeMs: number | undefined;
        // Light work per frame, paced apart for still and moving frames: moving frames also march the
        // view, so starting to orbit does not inherit the larger still budget. A growing cloud counts
        // as moving and needs its light at once, so moving frames start at a path per voxel too.
        const lightPaths = { still: 1, moving: 1 };
        let motionScale = 1;
        let frameIndex = 0;
        let lastChange = -SETTLE_FRAMES;
        let progress = { lightSamples: 0, viewSamples: 0, width: 0, height: 0 };
        let lastStats = 0;

        const tick = (now: number) => {
          if (disposed) {
            return;
          }

          raf = requestAnimationFrame(tick);
          advanceTransition(now);
          const time = now / 1000;
          const growing = clouds.filter((cloud) => cloud.growth < 1);
          for (const cloud of growing) {
            cloud.growth = Math.min(1, (time - cloud.bornAt) / GROW_SECONDS);
            gpu.bake(cloud);
          }

          const current = frame();
          updateOverlay(current);
          if (pending) {
            return;
          }

          const { resolution, ...light } = settings();
          const settingsKey = JSON.stringify(light);
          const viewKey = JSON.stringify([
            current.position,
            current.forward,
            current.width,
            current.height,
            resolution,
            debug()
          ]);
          // New light settings restart every cloud's light; the renderer itself notices which clouds changed.
          const lightReset = settingsKey !== lastSettingsKey;
          const sceneChanged = version !== lastVersion || growing.length > 0;
          const viewChanged = viewKey !== lastViewKey;
          lastSettingsKey = settingsKey;
          lastVersion = version;
          lastViewKey = viewKey;

          const lightDone = !lightReset && !sceneChanged && progress.lightSamples >= MAX_LIGHT_SAMPLES;
          const viewDone = !viewChanged && progress.viewSamples >= MAX_VIEW_SAMPLES;
          if (lightDone && viewDone) {
            if (lightDone && now - lastStats > 250) {
              lastStats = now;
              setStats({ ...progress, lightMs, viewMs, bakeMs });
            }

            return;
          }

          // Camera moves re-march the view; the light cache keeps refining underneath.
          frameIndex++;
          if (viewChanged || sceneChanged || lightReset) {
            lastChange = frameIndex;
          }

          const moving = frameIndex - lastChange < SETTLE_FRAMES;
          const pace = moving ? 'moving' : 'still';
          const paths = lightDone ? 0 : lightPaths[pace];
          const traceView = moving || lightDone || frameIndex % STILL_VIEW_INTERVAL === 0;
          const submitted = performance.now();
          pending = true;
          progress = gpu.render({
            frame: current,
            clouds,
            settings: { ...settings(), resolution: resolution * (moving ? motionScale : 1) },
            lightReset,
            lightPaths: paths,
            viewReset: viewChanged || lightReset || sceneChanged,
            viewHistory: paths > 0 ? 4 : MAX_VIEW_SAMPLES,
            traceView,
            debug: debug()
          });
          gpu.idle().then(() => {
            pending = false;
            const measured = gpu.gpuTimes();
            if (measured !== undefined) {
              lightMs = lightMs * 0.7 + (paths > 0 ? (measured.get('light') ?? 0) : 0) * 0.3;
              viewMs = traceView ? viewMs * 0.7 + (measured.get('view') ?? 0) * 0.3 : viewMs;
              bakeMs = growing.length > 0 ? measured.get('bake') : undefined;
            }

            // Still frames that also march the view say little about the light's own cost, so only
            // light-only frames pace it while nothing moves. Late frames cut the light work to a floor,
            // then the resolution while things move, then the light further; frames within budget
            // restore the resolution first, then add light work.
            if (!moving && traceView) {
              return;
            }

            const late = performance.now() - submitted > FRAME_BUDGET_MS;
            const floor = moving ? MOVING_LIGHT_FLOOR : MIN_LIGHT_PATHS;
            if (late && paths > floor) {
              lightPaths[pace] = Math.max(floor, paths * 0.75);
            } else if (late && moving && motionScale > MIN_MOTION_SCALE) {
              motionScale = Math.max(MIN_MOTION_SCALE, motionScale * 0.9);
            } else if (late && paths > MIN_LIGHT_PATHS) {
              lightPaths[pace] = Math.max(MIN_LIGHT_PATHS, paths * 0.75);
            } else if (!late && moving && motionScale < 1) {
              motionScale = Math.min(1, motionScale * 1.05);
            } else if (!late && paths > 0) {
              lightPaths[pace] = Math.min(16, paths * 1.1);
            }
          });

          if (now - lastStats > 250 || lightDone) {
            lastStats = now;
            setStats({ ...progress, lightMs, viewMs, bakeMs });
          }
        };
        return tick;
      }
    },

    /**
     * Fills the stroke drawn on screen with a cloud; see `shapeFromStroke`. Returns the outline the
     * cloud fills, on screen: the stroke closed back to its start, and drawn from the side closed
     * down to the base below its ends instead; undefined when no cloud grows.
     */
    addStroke(points: ScreenPoint[]): ScreenPoint[] | undefined {
      if (!renderer || points.length < 2) {
        return undefined;
      }

      if (clouds.length >= MAX_CLOUDS) {
        setNotice(`Up to ${MAX_CLOUDS} clouds: delete one to draw another.`);
        return undefined;
      }

      const current = frame();
      const { plane, world } = strokeToWorld(current, points, camera.distance);
      const base = Math.min(...world.map((point) => point[1]));
      const outline =
        plane === 'wall'
          ? [...points, ...[world[world.length - 1], world[0]].map(([x, , z]) => project(current, [x, base, z]))]
          : points;
      const centroid = world[Math.floor(world.length / 2)];
      const mpp = metersPerPixel(current, Math.max(1, dot(sub(centroid, current.position), current.forward)));
      // A thin line grows a cloud about this wide on screen; enclosed areas fill out to their outline.
      const thickness = STROKE_HALF_WIDTH * mpp;
      // Seeds follow the drawing order, so the same strokes always grow the same clouds.
      const seed = Math.imul(nextId, 0x9e3779b1) >>> 0;
      const { shape, origin } = shapeFromStroke(world, plane, current.right, thickness, seed, MAX_TOWER_RADIUS);
      const cloud = createCloud(nextId++, shape, origin, current.right, performance.now() / 1000);
      if (!renderer.bake(cloud)) {
        return undefined;
      }

      clouds.push(cloud);
      setNotice(undefined);
      changed();
      return outline;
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

    /**
     * Starts stretching the selected cloud by a frame handle; see `beginStretch`. While dragging, the
     * baked volume just stretches along; `end` bakes the cloud again at the usual voxel size.
     */
    beginStretch(handle: FrameHandle) {
      const cloud = selected();
      if (!cloud) {
        return undefined;
      }

      const apply = beginStretch(cloud, frame(), handle);
      return {
        move(dx: number, dy: number, keepAspect: boolean) {
          apply(dx, dy, keepAspect);
          changed();
        },
        end() {
          if (settleStretch(cloud) && renderer && !renderer.bake(cloud)) {
            setNotice('No room left to bake the stretched cloud at full detail.');
          }

          changed();
          updateOverlay(frame());
        }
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
