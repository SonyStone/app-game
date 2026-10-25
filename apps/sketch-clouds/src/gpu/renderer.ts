import type { CameraFrame } from '../scene/camera';
import { volumeToWorld, worldToVolume, type Cloud } from '../scene/cloud';
import { determinant } from '../scene/vec3';
import { ATLAS_SLOTS, createAtlas, MAX_CLOUDS, slotOrigin } from './atlas';
import {
  bakeShader,
  DENSITY_MIPS,
  downsampleShader,
  MAJORANT_GRID,
  majorantShader,
  MAX_FIELD_CELLS,
  VOLUME_RESOLUTION
} from './bakeShader';
import { createDebugView } from './debugView';
import { createDetailNoise } from './detailNoise';
import { displayShader } from './displayShader';
import { createGpuTimer, type PassTimes } from './gpuTimer';
import { gatherShader, resolveShader, sunShader } from './lightShader';
import { CLOUD_FLOATS, DETAIL_TILE, FRAME_FLOATS, LIGHT_RESOLUTION } from './sceneShader';
import { viewShader } from './viewShader';

/** Light and quality settings the panel edits. */
export type RenderSettings = {
  /** Scattering events per light path before it ends. */
  bounces: number;
  /** Extinction multiplier; 1 is 0.08 per meter in the cloud core. */
  density: number;
  /** Sun height above the horizon, in degrees. */
  sunElevation: number;
  /** Sun direction around the vertical axis, in degrees; 0 is −z. */
  sunAzimuth: number;
  /** View resolution as a fraction of the canvas' CSS pixels. */
  resolution: number;
};

/** What one call to `render` updates and draws. */
export type RenderInput = {
  frame: CameraFrame;
  clouds: readonly Cloud[];
  settings: RenderSettings;
  /**
   * Restarts every cloud's light, as after a change to the light settings. A cloud that is new, moved,
   * stretched or growing restarts its own light without this, and every cloud's sun shadow follows.
   */
  lightReset: boolean;
  /**
   * Paths to add to every light voxel of the clouds still refining (below `MAX_LIGHT_SAMPLES`) this
   * frame; 0 adds none. Below 1 it is the share of their voxels that get one path, taken in turn
   * across frames.
   */
  lightPaths: number;
  /** Restarts the view's anti-aliasing average. */
  viewReset: boolean;
  /** Frames the view average keeps; older ones fade out, so a short history follows a changing light. */
  viewHistory: number;
  /** Whether to march the view this frame; otherwise only the last image is shown again. */
  traceView: boolean;
  /** Draws the generation debug view instead of the clouds: occupied majorant cells and surface lobes. */
  debug: boolean;
};

/** Progress after a `render` call. */
export type RenderProgress = {
  /**
   * Paths averaged into the light voxels of the least refined cloud since its light last changed;
   * fractional while frames gather part of the voxels. `MAX_LIGHT_SAMPLES` when there are no clouds.
   */
  lightSamples: number;
  /** Jittered view frames averaged since the view last changed. */
  viewSamples: number;
  /** View size in pixels. */
  width: number;
  height: number;
};

/** Light paths per voxel after which a cloud's light cache stops refining until its light changes. */
export const MAX_LIGHT_SAMPLES = 1024;

/** Thrown when the browser or GPU cannot run the renderer; the message is meant for the user. */
export class WebGpuUnavailableError extends Error {}

/**
 * Sets up WebGPU on `canvas` and returns the cloud renderer: density bakes into a shared atlas, a
 * per-cloud light cache refined progressively (see `lightShader`), a noise-free view march over it,
 * and the display pass. Throws `WebGpuUnavailableError` when WebGPU is missing. Call `destroy` to
 * release the device.
 */
export async function createRenderer(canvas: HTMLCanvasElement) {
  if (!('gpu' in navigator)) {
    throw new WebGpuUnavailableError('This browser does not support WebGPU.');
  }

  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) {
    throw new WebGpuUnavailableError('WebGPU is available, but no suitable GPU adapter was found.');
  }

  const device = await adapter.requestDevice({
    requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [],
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize
    }
  });
  // Validation errors would otherwise only show as a black canvas.
  device.addEventListener('uncapturederror', (event) => console.error('WebGPU:', event.error.message));
  const context = canvas.getContext('webgpu');
  if (!context) {
    throw new WebGpuUnavailableError('Could not create a WebGPU canvas context.');
  }

  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const timer = createGpuTimer(device);
  const detailNoise = createDetailNoise(device);
  const atlas = createAtlas(device);
  const majorants = device.createBuffer({
    label: 'majorants',
    size: MAX_CLOUDS * MAJORANT_GRID ** 3 * 4,
    usage: GPUBufferUsage.STORAGE
  });
  const bakeTimer = createGpuTimer(device);
  const bake = createBakePass(device, atlas.texture, majorants, bakeTimer);
  const light = createLightCache(device);
  const frameBuffer = device.createBuffer({
    size: FRAME_FLOATS * 4,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
  });
  const cloudBuffer = device.createBuffer({
    size: MAX_CLOUDS * CLOUD_FLOATS * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  });
  const displayBuffer = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });

  const sceneLayout = layout(device, [
    { buffer: { type: 'uniform' } },
    { buffer: { type: 'read-only-storage' } },
    { texture: { sampleType: 'float', viewDimension: '3d' } },
    { sampler: { type: 'filtering' } },
    { buffer: { type: 'read-only-storage' } },
    { texture: { sampleType: 'float', viewDimension: '3d' } },
    { sampler: { type: 'filtering' } }
  ]);
  const scene = device.createBindGroup({
    layout: sceneLayout,
    entries: [
      { binding: 0, resource: { buffer: frameBuffer } },
      { binding: 1, resource: { buffer: cloudBuffer } },
      { binding: 2, resource: atlas.texture.createView() },
      { binding: 3, resource: sampler },
      { binding: 4, resource: { buffer: majorants } },
      { binding: 5, resource: detailNoise.createView() },
      {
        binding: 6,
        resource: device.createSampler({
          magFilter: 'linear',
          minFilter: 'linear',
          addressModeU: 'repeat',
          addressModeV: 'repeat',
          addressModeW: 'repeat'
        })
      }
    ]
  });
  const sampledLight = { texture: { sampleType: 'float', viewDimension: '3d' } } as const;
  const sunPass = computePass(
    device,
    sceneLayout,
    sunShader,
    [{ buffer: { type: 'storage' } }, { buffer: { type: 'storage' } }],
    [light.sun, light.sum]
  );
  const gatherPass = computePass(
    device,
    sceneLayout,
    gatherShader,
    [{ buffer: { type: 'storage' } }, sampledLight],
    [light.sum, light.atlas.createView()]
  );
  const resolvePass = computePass(
    device,
    sceneLayout,
    resolveShader,
    [
      { buffer: { type: 'read-only-storage' } },
      { buffer: { type: 'read-only-storage' } },
      { storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '3d' } }
    ],
    [light.sum, light.sun, light.atlas.createView()]
  );
  const viewLayout = layout(device, [sampledLight, { buffer: { type: 'storage' } }]);
  const viewPipeline = device.createComputePipeline({
    label: 'view',
    layout: device.createPipelineLayout({ bindGroupLayouts: [sceneLayout, viewLayout] }),
    compute: { module: device.createShaderModule({ code: viewShader }), entryPoint: 'main' }
  });
  const debugView = createDebugView(device, format, { layout: sceneLayout, frame: frameBuffer, clouds: cloudBuffer });
  const displayModule = device.createShaderModule({ code: displayShader });
  const displayPipeline = device.createRenderPipeline({
    label: 'display',
    layout: 'auto',
    vertex: { module: displayModule, entryPoint: 'vertexMain' },
    fragment: { module: displayModule, entryPoint: 'fragmentMain', targets: [{ format }] },
    primitive: { topology: 'triangle-list' }
  });

  let accum: { buffer: GPUBuffer; view: GPUBindGroup; display: GPUBindGroup; capacity: number } | undefined;
  let viewWidth = 0;
  let viewHeight = 0;
  let viewSamples = 0;
  // What each cloud's light was gathered for and how many paths per voxel it holds, by cloud id.
  const lightState = new Map<number, { key: string; samples: number; reset: boolean }>();
  // The workgroup row of light voxel slices the next partial gather starts at.
  let lightCursor = 0;
  let seed = 1;

  return {
    /**
     * Bakes the cloud's density into its atlas slot as far as it has condensed (`Cloud.growth`);
     * returns `false` when every slot is taken.
     */
    bake(cloud: Cloud) {
      const fresh = atlas.slotOf(cloud.id) === undefined;
      const slot = atlas.claim(cloud.id);
      if (slot === undefined) {
        return false;
      }

      if (fresh) {
        light.clear(slot);
      }

      bake.run(cloud, slot);
      return true;
    },

    /** Frees the slot of a removed cloud. */
    release(cloudId: number) {
      atlas.release(cloudId);
    },

    /** Updates the light cache and the view as `input` asks and shows the view. */
    render(input: RenderInput): RenderProgress {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvasWidth = Math.max(1, Math.round(input.frame.width * dpr));
      const canvasHeight = Math.max(1, Math.round(input.frame.height * dpr));
      if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) {
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
      }

      const width = Math.max(8, Math.round(input.frame.width * input.settings.resolution));
      const height = Math.max(8, Math.round(input.frame.height * input.settings.resolution));
      const bindings = ensureAccum(width * height);
      if (input.viewReset || width !== viewWidth || height !== viewHeight) {
        viewSamples = 0;
        viewWidth = width;
        viewHeight = height;
      }

      const { ordered, refining, sunChanged } = planLight(input);
      writeClouds(ordered);
      // Light voxels run in workgroups of 4×4×4; a row is one workgroup deep in the stacked slices.
      const rows = (LIGHT_RESOLUTION / 4) * ordered.length;
      const refiningRows = (LIGHT_RESOLUTION / 4) * refining;
      const gatherRows = Math.min(refiningRows, Math.max(1, Math.ceil(input.lightPaths * refiningRows)));
      const gather = input.lightPaths > 0 && refining > 0;
      const paths = Math.max(1, Math.round(input.lightPaths));
      lightCursor %= Math.max(refiningRows, 1);
      device.queue.writeBuffer(
        frameBuffer,
        0,
        frameData(input, ordered.length, refining, width, height, viewSamples, paths, lightCursor * 4, seed++)
      );

      const passes: { label: string; record: (pass: GPUComputePassEncoder) => void }[] = [];
      const groups = [LIGHT_RESOLUTION / 4, LIGHT_RESOLUTION / 4] as const;
      if (sunChanged && rows > 0) {
        passes.push({ label: 'light', record: (pass) => sunPass.run(pass, scene, ...groups, rows) });
      }

      if (gather) {
        passes.push({ label: 'light', record: (pass) => gatherPass.run(pass, scene, ...groups, gatherRows) });
        for (const cloud of ordered.slice(0, refining)) {
          lightState.get(cloud.id)!.samples += (paths * gatherRows) / refiningRows;
        }

        lightCursor += gatherRows;
      }

      if ((sunChanged || gather) && rows > 0) {
        passes.push({ label: 'light', record: (pass) => resolvePass.run(pass, scene, ...groups, rows) });
      }

      const lightSamples = Math.min(MAX_LIGHT_SAMPLES, ...[...lightState.values()].map((state) => state.samples));

      if (input.traceView && !input.debug) {
        passes.push({
          label: 'view',
          record: (pass) => {
            pass.setPipeline(viewPipeline);
            pass.setBindGroup(0, scene);
            pass.setBindGroup(1, bindings.view);
            pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
          }
        });
        viewSamples++;
      }

      const encoder = device.createCommandEncoder();
      for (const { label, record } of passes) {
        const pass = encoder.beginComputePass({ timestampWrites: timer?.pass(label) });
        record(pass);
        pass.end();
      }

      if (input.debug) {
        debugView.encode(encoder, scene, ordered, context.getCurrentTexture().createView(), timer?.pass('view'));
        timer?.collect(encoder);
        device.queue.submit([encoder.finish()]);
        viewSamples++;
        return { lightSamples, viewSamples, width, height };
      }

      timer?.collect(encoder);

      const display = new ArrayBuffer(32);
      new Uint32Array(display, 0, 2).set([width, height]);
      new Float32Array(display, 8, 3).set([canvasWidth, canvasHeight, EXPOSURE]);
      device.queue.writeBuffer(displayBuffer, 0, display);
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: [0, 0, 0, 1]
          }
        ]
      });
      pass.setPipeline(displayPipeline);
      pass.setBindGroup(0, bindings.display);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
      return { lightSamples, viewSamples, width, height };
    },

    /** Resolves when the GPU has finished the submitted work; used to pace work per frame. */
    idle() {
      return device.queue.onSubmittedWorkDone();
    },

    /**
     * GPU milliseconds of the last measured frame's `light` and `view` passes and of the last measured
     * `bake`; `undefined` without timestamp queries.
     */
    gpuTimes(): PassTimes | undefined {
      if (!timer) {
        return undefined;
      }

      return new Map([...timer.latest(), ...(bakeTimer?.latest() ?? [])]);
    },

    destroy() {
      accum?.buffer.destroy();
      debugView.destroy();
      atlas.texture.destroy();
      light.destroy();
      device.destroy();
    }
  };

  /** The view's accumulation buffer, grown to hold `pixels` and bound to the view and display passes. */
  function ensureAccum(pixels: number) {
    if (accum && accum.capacity >= pixels) {
      return accum;
    }

    accum?.buffer.destroy();
    const capacity = Math.ceil(pixels * 1.25);
    const buffer = device.createBuffer({ label: 'accumulation', size: capacity * 16, usage: GPUBufferUsage.STORAGE });
    accum = {
      buffer,
      capacity,
      view: device.createBindGroup({
        layout: viewPipeline.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: light.atlas.createView() },
          { binding: 1, resource: { buffer } }
        ]
      }),
      display: device.createBindGroup({
        layout: displayPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer } },
          { binding: 1, resource: { buffer: displayBuffer } }
        ]
      })
    };
    viewSamples = 0;
    return accum;
  }

  /**
   * Finds the clouds whose light must restart: new ones, ones moved, stretched or growing since their
   * light was gathered, and all of them on `lightReset`. Orders the clouds with a baked volume so the
   * ones still refining come first, which is the share the gather covers. The sun's transmittance
   * changes for every cloud when any cloud changes or goes away, since clouds shadow each other.
   */
  function planLight(input: RenderInput) {
    const present = input.clouds.filter((cloud) => atlas.slotOf(cloud.id) !== undefined).slice(0, MAX_CLOUDS);
    const ids = new Set(present.map((cloud) => cloud.id));
    let sunChanged = false;
    for (const id of lightState.keys()) {
      if (!ids.has(id)) {
        lightState.delete(id);
        sunChanged = true;
      }
    }

    for (const cloud of present) {
      const key = JSON.stringify([cloud.center, cloud.basis, cloud.growth]);
      const state = lightState.get(cloud.id);
      if (input.lightReset || !state || state.key !== key) {
        lightState.set(cloud.id, { key, samples: 0, reset: true });
        sunChanged = true;
      } else {
        state.reset = false;
      }
    }

    const refining = present.filter((cloud) => lightState.get(cloud.id)!.samples < MAX_LIGHT_SAMPLES);
    const settled = present.filter((cloud) => !refining.includes(cloud));
    return { ordered: [...refining, ...settled], refining: refining.length, sunChanged };
  }

  /** Uploads the records of `clouds`, which all have a baked volume, in order. */
  function writeClouds(clouds: readonly Cloud[]) {
    const buffer = new ArrayBuffer(MAX_CLOUDS * CLOUD_FLOATS * 4);
    const data = new Float32Array(buffer);
    const slots = new Uint32Array(buffer);
    let count = 0;
    clouds.forEach((cloud) => {
      const slot = atlas.slotOf(cloud.id)!;

      const to = worldToVolume(cloud);
      const from = volumeToWorld(cloud);
      const origin = slotOrigin(slot).map((texel, axis) => texel / (ATLAS_SLOTS[axis] * VOLUME_RESOLUTION));
      // The march step is one density voxel along the volume's shortest world axis.
      const step =
        Math.min(...[0, 1, 2].map((axis) => Math.hypot(from[axis * 3], from[axis * 3 + 1], from[axis * 3 + 2]))) *
        (2 / VOLUME_RESOLUTION);
      const base = count * CLOUD_FLOATS;
      // A young cloud is thin all over, so its first wisps are translucent: density rises
      // geometrically over the growth, on top of the baked condensation from the outline inward.
      data.set([...cloud.center, YOUNG_DENSITY ** (1 - cloud.growth)], base);
      for (let column = 0; column < 3; column++) {
        data.set(to.slice(column * 3, column * 3 + 3), base + 4 + column * 4);
        data.set(from.slice(column * 3, column * 3 + 3), base + 16 + column * 4);
      }
      data.set(origin, base + 28);
      slots[base + 31] = slot;
      data[base + 32] = step;
      // The detail noise tiles every DETAIL_TILE lobe radii of the cloud's own meters.
      data.set(
        cloud.shape.halfExtent.map((half) => half / (cloud.shape.radius * DETAIL_TILE)),
        base + 33
      );
      // Lobe size in world meters, for marches that must reach across a lobe.
      data[base + 36] = cloud.shape.radius * Math.cbrt(Math.abs(determinant(cloud.basis)));
      slots[base + 37] = lightState.get(cloud.id)!.reset ? 1 : 0;
      data[base + 38] = bakeSeed(cloud);
      count++;
    });
    device.queue.writeBuffer(cloudBuffer, 0, data);
  }
}

/** The renderer returned by `createRenderer`. */
export type Renderer = Awaited<ReturnType<typeof createRenderer>>;

/** A bind group layout of compute-visible entries, numbered in order. */
function layout(device: GPUDevice, entries: Omit<GPUBindGroupLayoutEntry, 'binding' | 'visibility'>[]) {
  return device.createBindGroupLayout({
    entries: entries.map((entry, binding) => ({ ...entry, binding, visibility: GPUShaderStage.COMPUTE }))
  });
}

/** A compute pipeline over the scene group plus one pass group bound to `resources`. */
function computePass(
  device: GPUDevice,
  sceneLayout: GPUBindGroupLayout,
  code: string,
  entries: Omit<GPUBindGroupLayoutEntry, 'binding' | 'visibility'>[],
  resources: (GPUBuffer | GPUTextureView)[]
) {
  const passLayout = layout(device, entries);
  const pipeline = device.createComputePipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [sceneLayout, passLayout] }),
    compute: { module: device.createShaderModule({ code }), entryPoint: 'main' }
  });
  const group = device.createBindGroup({
    layout: passLayout,
    entries: resources.map((resource, binding) => ({
      binding,
      resource: resource instanceof GPUBuffer ? { buffer: resource } : resource
    }))
  });
  return {
    run(pass: GPUComputePassEncoder, scene: GPUBindGroup, x: number, y: number, z: number) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, scene);
      pass.setBindGroup(1, group);
      pass.dispatchWorkgroups(x, y, z);
    }
  };
}

/** Storage for the light cache: per-voxel sums and sun transmittance, and the filterable atlas built from them. */
function createLightCache(device: GPUDevice) {
  const voxels = MAX_CLOUDS * LIGHT_RESOLUTION ** 3;
  const sum = device.createBuffer({
    label: 'light sums',
    size: voxels * 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  });
  const sun = device.createBuffer({ label: 'sun transmittance', size: voxels * 4, usage: GPUBufferUsage.STORAGE });
  const atlas = device.createTexture({
    label: 'light atlas',
    dimension: '3d',
    format: 'rgba16float',
    size: ATLAS_SLOTS.map((slots) => slots * LIGHT_RESOLUTION) as [number, number, number],
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
  });
  return {
    sum,
    sun,
    atlas,
    /** Zeroes a slot's gathered light, so a new cloud does not start from the last one's. */
    clear(slot: number) {
      const bytes = LIGHT_RESOLUTION ** 3 * 16;
      const encoder = device.createCommandEncoder();
      encoder.clearBuffer(sum, slot * bytes, bytes);
      device.queue.submit([encoder.finish()]);
    },
    destroy() {
      sum.destroy();
      sun.destroy();
      atlas.destroy();
    }
  };
}

/** Packs the `Frame` uniform of the scene shaders. */
function frameData(
  input: RenderInput,
  cloudCount: number,
  lightClouds: number,
  width: number,
  height: number,
  viewSample: number,
  lightPaths: number,
  lightOffset: number,
  seed: number
) {
  const { frame, settings } = input;
  const data = new ArrayBuffer(FRAME_FLOATS * 4);
  const f = new Float32Array(data);
  const u = new Uint32Array(data);
  const elevation = (settings.sunElevation * Math.PI) / 180;
  const azimuth = (settings.sunAzimuth * Math.PI) / 180;
  f.set([...frame.position, frame.tanHalfFov], 0);
  f.set([...frame.right, width / height], 4);
  f.set([...frame.up, settings.density * SIGMA], 8);
  f.set(frame.forward, 12);
  u[15] = viewSample;
  f.set([Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), -Math.cos(elevation) * Math.cos(azimuth)], 16);
  u[19] = cloudCount;
  f.set(SUN_COLOR, 20);
  u[23] = Math.max(1, Math.round(settings.bounces));
  f.set(ZENITH, 24);
  u[27] = width;
  f.set(HORIZON, 28);
  u[31] = height;
  f.set(GROUND_ALBEDO, 32);
  f[35] = FOG_DENSITY;
  u[36] = seed;
  f[37] = 0.99;
  u[38] = lightClouds;
  u[39] = lightPaths;
  // The first view frame samples pixel centers; later ones spread over the pixel for anti-aliasing.
  f.set(viewSample === 0 ? [0.5, 0.5] : [halton(viewSample, 2), halton(viewSample, 3)], 40);
  f[42] = input.viewHistory;
  u[43] = lightOffset;
  return data;
}

function halton(index: number, base: number) {
  let result = 0;
  let fraction = 1 / base;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    result += fraction * (i % base);
    fraction /= base;
  }

  return result;
}

/** Density scale of a cloud the moment it is drawn; it rises geometrically to 1 as it grows. */
const YOUNG_DENSITY = 0.05;
/** Depth of the soft surface the bake leaves for the detail noise to erode, in lobe radii. */
const BAKE_BAND = 0.8;
/** Deepest crease the bake's Worley lobes carve into the body, in lobe radii. */
const BAKE_LOBES = 1;
/** The cloud's seed as the bake shader takes it, in [0, 1). */
function bakeSeed(cloud: Cloud) {
  return (cloud.shape.seed % 1000) / 1000;
}

/** Brightness scale applied before tone mapping. */
const EXPOSURE = 1.2;
/** Extinction per meter in the cloud core at density 1. */
const SIGMA = 0.08;
/** Haze extinction per meter at sea level; it thins out with height. */
const FOG_DENSITY = 1.4e-4;
const SUN_COLOR = [6, 5.6, 5.1];
const ZENITH = [0.014, 0.042, 0.15];
const HORIZON = [0.34, 0.32, 0.33];
const GROUND_ALBEDO = [0.012, 0.022, 0.045];

/**
 * The compute passes that turn an outline field into a density volume, copy it into an atlas slot with its
 * blurred mip levels and reduce it to the slot's majorant grid.
 */
function createBakePass(
  device: GPUDevice,
  atlasTexture: GPUTexture,
  majorants: GPUBuffer,
  timer: ReturnType<typeof createGpuTimer>
) {
  const pipeline = device.createComputePipeline({
    label: 'bake',
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: bakeShader }), entryPoint: 'main' }
  });
  const params = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const fieldBuffer = device.createBuffer({
    size: MAX_FIELD_CELLS * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  });
  const voxels = device.createBuffer({
    size: 256 * VOLUME_RESOLUTION * VOLUME_RESOLUTION,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
  });
  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: params } },
      { binding: 1, resource: { buffer: fieldBuffer } },
      { binding: 2, resource: { buffer: voxels } }
    ]
  });

  const majorantPipeline = device.createComputePipeline({
    label: 'majorants',
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: majorantShader }), entryPoint: 'main' }
  });
  const slotBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const majorantBindGroup = device.createBindGroup({
    layout: majorantPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: slotBuffer } },
      { binding: 1, resource: { buffer: voxels } },
      { binding: 2, resource: { buffer: majorants } }
    ]
  });

  // Mip levels ping-pong between two buffers; each level gets its own size uniform.
  const downsamplePipeline = device.createComputePipeline({
    label: 'density mips',
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: downsampleShader }), entryPoint: 'main' }
  });
  const mipBuffers = [0, 1].map(() =>
    device.createBuffer({
      size: 256 * (VOLUME_RESOLUTION / 2) ** 2,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    })
  );
  const mipLevels = Array.from({ length: DENSITY_MIPS }, (_, i) => {
    const level = i + 1;
    const resolution = VOLUME_RESOLUTION >> level;
    const size = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(size, 0, new Uint32Array([resolution, 0, 0, 0]));
    const source = i === 0 ? voxels : mipBuffers[(i - 1) % 2];
    const target = mipBuffers[i % 2];
    const group = device.createBindGroup({
      layout: downsamplePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: size } },
        { binding: 1, resource: { buffer: source } },
        { binding: 2, resource: { buffer: target } }
      ]
    });
    return { level, resolution, group, target };
  });

  return {
    run(cloud: Cloud, slot: number) {
      const { shape } = cloud;
      const { field } = shape;
      device.queue.writeBuffer(fieldBuffer, 0, field.distances);

      const data = new ArrayBuffer(96);
      const f = new Float32Array(data);
      const u = new Uint32Array(data);
      f.set(
        shape.halfExtent.map((h) => -h),
        0
      );
      u[3] = shape.plane === 'wall' ? 1 : 0;
      f.set([...shape.halfExtent.map((h) => h * 2), shape.radius], 4);
      f.set([...field.origin, field.cell, cloud.growth], 8);
      u.set([field.columns, field.rows], 12);
      f.set([shape.baseY, bakeSeed(cloud)], 14);
      f.set(
        [
          shape.profileRadius,
          shape.radius * BAKE_BAND,
          shape.radius * BAKE_LOBES,
          Math.max(field.deepest, field.cell),
          shape.peak
        ],
        16
      );
      device.queue.writeBuffer(params, 0, data);
      device.queue.writeBuffer(slotBuffer, 0, new Uint32Array([slot, 0, 0, 0]));

      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass({ timestampWrites: timer?.pass('bake') });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(VOLUME_RESOLUTION / 16, VOLUME_RESOLUTION / 4, VOLUME_RESOLUTION / 4);
      pass.setPipeline(majorantPipeline);
      pass.setBindGroup(0, majorantBindGroup);
      pass.dispatchWorkgroups(MAJORANT_GRID / 4, MAJORANT_GRID / 4, MAJORANT_GRID / 4);
      pass.end();
      encoder.copyBufferToTexture(
        { buffer: voxels, bytesPerRow: 256, rowsPerImage: VOLUME_RESOLUTION },
        { texture: atlasTexture, origin: slotOrigin(slot) },
        [VOLUME_RESOLUTION, VOLUME_RESOLUTION, VOLUME_RESOLUTION]
      );
      for (const { level, resolution, group, target } of mipLevels) {
        const mip = encoder.beginComputePass({ timestampWrites: timer?.pass('bake') });
        mip.setPipeline(downsamplePipeline);
        mip.setBindGroup(0, group);
        mip.dispatchWorkgroups(Math.ceil(resolution / 16), Math.ceil(resolution / 4), Math.ceil(resolution / 4));
        mip.end();
        encoder.copyBufferToTexture(
          { buffer: target, bytesPerRow: 256, rowsPerImage: resolution },
          { texture: atlasTexture, mipLevel: level, origin: slotOrigin(slot, resolution) },
          [resolution, resolution, resolution]
        );
      }
      timer?.collect(encoder);
      device.queue.submit([encoder.finish()]);
    }
  };
}
