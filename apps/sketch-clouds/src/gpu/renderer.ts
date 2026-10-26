import type { CameraFrame } from '../scene/camera';
import { volumeToWorld, worldToVolume, type Cloud } from '../scene/cloud';
import { BODY_BLEND, CELL_VOXELS, VOXEL_METERS, type CloudShape } from '../scene/cloudShape';
import { determinant, invertMat3, mulMat3Vec } from '../scene/vec3';
import { ATLAS_CELLS, ATLAS_SIZE, createAtlas, DENSITY_MIPS, LIGHT_SLOTS, MAX_CLOUDS, type AtlasRegion } from './atlas';
import {
  billowShader,
  densityShader,
  downsampleShader,
  majorantShader,
  MAX_FIELD_CELLS,
  SUPPORT_BAND,
  supportShader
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
    size: ATLAS_CELLS[0] * ATLAS_CELLS[1] * ATLAS_CELLS[2] * 4,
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
  // Counts partial gathers, so they take the scattered shares of voxels in turn.
  let lightPhase = 0;
  let seed = 1;

  return {
    /**
     * Bakes the cloud's density into its block of the atlas as far as it has condensed
     * (`Cloud.growth`); returns `false` when the atlas has no room or every light slot is taken.
     */
    bake(cloud: Cloud) {
      const fresh = atlas.regionOf(cloud.id) === undefined;
      const region = atlas.claim(cloud.id, cellsOf(cloud.shape));
      if (!region) {
        return false;
      }

      if (fresh) {
        light.clear(region.slot);
      }

      bake.run(cloud, region);
      return true;
    },

    /** Frees the atlas block and light slot of a removed cloud. */
    release(cloudId: number) {
      atlas.release(cloudId);
      bake.forget(cloudId);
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
      const gather = input.lightPaths > 0 && refining > 0;
      const paths = Math.max(1, Math.round(input.lightPaths));
      const stride = input.lightPaths >= 1 ? 1 : Math.max(1, Math.round(1 / input.lightPaths));
      lightPhase = (lightPhase + 1) % stride;
      device.queue.writeBuffer(
        frameBuffer,
        0,
        frameData(input, ordered.length, refining, width, height, viewSamples, paths, [lightPhase, stride], seed++)
      );

      const passes: { label: string; record: (pass: GPUComputePassEncoder) => void }[] = [];
      const groups = [LIGHT_RESOLUTION / 4, LIGHT_RESOLUTION / 4] as const;
      if (sunChanged && rows > 0) {
        passes.push({ label: 'light', record: (pass) => sunPass.run(pass, scene, ...groups, rows) });
      }

      if (gather) {
        passes.push({ label: 'light', record: (pass) => gatherPass.run(pass, scene, ...groups, refiningRows) });
        for (const cloud of ordered.slice(0, refining)) {
          lightState.get(cloud.id)!.samples += paths / stride;
        }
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
    const present = input.clouds.filter((cloud) => atlas.regionOf(cloud.id) !== undefined).slice(0, MAX_CLOUDS);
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
      const { cellOrigin, cells, slot } = atlas.regionOf(cloud.id)!;
      const to = worldToVolume(cloud);
      const from = volumeToWorld(cloud);
      // The march step is one density voxel along the volume's shortest world axis.
      const step = Math.min(
        ...[0, 1, 2].map(
          (axis) =>
            (Math.hypot(from[axis * 3], from[axis * 3 + 1], from[axis * 3 + 2]) * 2) / (cells[axis] * CELL_VOXELS)
        )
      );
      const base = count * CLOUD_FLOATS;
      // A young cloud is thin all over, so its first wisps are translucent: density rises
      // geometrically over the growth, on top of the baked condensation from the outline inward.
      data.set([...cloud.center, YOUNG_DENSITY ** (1 - cloud.growth)], base);
      for (let column = 0; column < 3; column++) {
        data.set(to.slice(column * 3, column * 3 + 3), base + 4 + column * 4);
        data.set(from.slice(column * 3, column * 3 + 3), base + 16 + column * 4);
      }
      data.set(
        cellOrigin.map((cell, axis) => (cell * CELL_VOXELS) / ATLAS_SIZE[axis]),
        base + 28
      );
      slots[base + 31] = slot;
      data.set(
        cells.map((count, axis) => (count * CELL_VOXELS) / ATLAS_SIZE[axis]),
        base + 32
      );
      data[base + 35] = step;
      slots.set(cellOrigin, base + 36);
      // Lobe size in world meters, for marches that must reach across a lobe.
      data[base + 39] = cloud.shape.radius * Math.cbrt(Math.abs(determinant(cloud.basis)));
      slots.set(cells, base + 40);
      slots[base + 43] = lightState.get(cloud.id)!.reset ? 1 : 0;
      // The detail noise tiles every DETAIL_TILE lobe radii of the cloud's own meters.
      data.set(
        cloud.shape.halfExtent.map((half) => half / (cloud.shape.radius * DETAIL_TILE)),
        base + 44
      );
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
    size: LIGHT_SLOTS.map((slots) => slots * LIGHT_RESOLUTION) as [number, number, number],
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
  /** Which scattered share of the light voxels the gather takes, and how many shares there are. */
  [lightPhase, lightStride]: [number, number],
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
  u[43] = lightPhase;
  u[44] = lightStride;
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
/** Majorant cells the shape's volume spans per axis, at most the atlas' size. */
function cellsOf(shape: CloudShape): [number, number, number] {
  return shape.halfExtent.map((half, axis) =>
    Math.min(ATLAS_CELLS[axis], Math.max(1, Math.round((half * 2) / (VOXEL_METERS * CELL_VOXELS))))
  ) as [number, number, number];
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
 * The compute passes that bake a cloud (see `bakeShader`): once per shape, its support and billows
 * into a float shape field kept while the cloud grows (`supportShader`, `billowShader`); then on every
 * bake, the field into 8-bit density (`densityShader`), reduced to majorant cells and copied with its
 * blurred mip levels into the cloud's block of the atlas. Staging buffers grow to the largest block
 * baked so far.
 */
function createBakePass(
  device: GPUDevice,
  atlasTexture: GPUTexture,
  majorants: GPUBuffer,
  timer: ReturnType<typeof createGpuTimer>
) {
  const pipeline = (label: string, code: string) =>
    device.createComputePipeline({
      label,
      layout: 'auto',
      compute: { module: device.createShaderModule({ code }), entryPoint: 'main' }
    });
  const supportPipeline = pipeline('support', supportShader);
  const billowPipeline = pipeline('billows', billowShader);
  const densityPipeline = pipeline('density', densityShader);
  const majorantPipeline = pipeline('majorants', majorantShader);
  const downsamplePipeline = pipeline('density mips', downsampleShader);
  const uniform = () => device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const params = uniform();
  const block = uniform();
  const levels = Array.from({ length: DENSITY_MIPS }, uniform);
  const fieldBuffer = device.createBuffer({
    size: MAX_FIELD_CELLS * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  });
  const storage = (bytes: number, extra = 0) =>
    device.createBuffer({ size: Math.max(16, bytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | extra });
  let buffers: { bytes: number; voxels: GPUBuffer; mips: GPUBuffer[] } | undefined;
  let sphereBuffers: { items: number; spheres: GPUBuffer; heads: GPUBuffer; start: GPUBuffer; list: GPUBuffer } | undefined;
  // The support's sharp and blended fields, which the billows read into the cloud's shape field.
  let support: { sharp: GPUBuffer; blended: GPUBuffer } | undefined;
  // Each growing cloud's shape field, by cloud id, until its last bake.
  const shapes = new Map<number, { shape: CloudShape; buffer: GPUBuffer }>();

  return {
    /**
     * Bakes `cloud` as far as it has condensed into its block of the atlas. The shape passes run once
     * per shape; their field stays while the cloud grows, so later bakes only condense it again, and
     * goes once the cloud has fully condensed.
     */
    run(cloud: Cloud, { cellOrigin, cells }: AtlasRegion) {
      const { shape } = cloud;
      const { field } = shape;
      const size = cells.map((count) => count * CELL_VOXELS) as [number, number, number];
      const count = size[0] * size[1] * size[2];
      const rowBytes = (dimension: number) => Math.ceil(dimension / 256) * 256;
      const staging = ensureBuffers(rowBytes(size[0]) * size[1] * size[2]);
      device.queue.writeBuffer(fieldBuffer, 0, field.signed);

      const data = new ArrayBuffer(192);
      const f = new Float32Array(data);
      const u = new Uint32Array(data);
      f.set(
        shape.halfExtent.map((h) => -h),
        0
      );
      u[3] = shape.plane === 'wall' ? 1 : 0;
      f.set(
        shape.halfExtent.map((h, axis) => (h * 2) / size[axis]),
        4
      );
      u[7] = rowBytes(size[0]) / 4;
      u.set(size, 8);
      f[11] = cloud.growth;
      const grid = sphereGrid(shape);
      f.set([...grid.origin, grid.cell], 12);
      u.set(grid.size, 16);
      f.set([...field.origin, field.cell, shape.baseY], 20);
      u.set([field.columns, field.rows], 24);
      f.set([(shape.seed % 1000) / 1000, Math.max(field.deepest, field.cell)], 26);
      for (let column = 0; column < 3; column++) {
        f.set(shape.unstretch.slice(column * 3, column * 3 + 3), 28 + column * 4);
      }

      // The cloud's top, above the middle of its bounds as its base is below.
      f[40] = shape.tightMax[1];
      device.queue.writeBuffer(params, 0, data);
      device.queue.writeBuffer(block, 0, new Uint32Array([...size, rowBytes(size[0]) / 4, ...cellOrigin, 0]));

      const encoder = device.createCommandEncoder();
      let cached = shapes.get(cloud.id);
      if (!cached || cached.shape !== shape) {
        cached?.buffer.destroy();
        cached = { shape, buffer: storage(count * 4) };
        shapes.set(cloud.id, cached);
        encodeShape(encoder, shape, grid, size, cached.buffer);
      }

      const pass = encoder.beginComputePass({ timestampWrites: timer?.pass('bake') });
      pass.setPipeline(densityPipeline);
      pass.setBindGroup(0, group(densityPipeline, [params, fieldBuffer, staging.voxels, cached.buffer]));
      pass.dispatchWorkgroups(Math.ceil(size[0] / 16), size[1] / 4, size[2] / 4);
      pass.setPipeline(majorantPipeline);
      pass.setBindGroup(0, group(majorantPipeline, [block, staging.voxels, majorants]));
      pass.dispatchWorkgroups(Math.ceil(cells[0] / 4), Math.ceil(cells[1] / 4), Math.ceil(cells[2] / 4));
      pass.end();
      const texel = cellOrigin.map((cell) => cell * CELL_VOXELS);
      encoder.copyBufferToTexture(
        { buffer: staging.voxels, bytesPerRow: rowBytes(size[0]), rowsPerImage: size[1] },
        { texture: atlasTexture, origin: texel },
        size
      );

      levels.forEach((uniformBuffer, i) => {
        const level = i + 1;
        const levelSize = size.map((dimension) => dimension >> level) as [number, number, number];
        const source = i === 0 ? staging.voxels : staging.mips[(i - 1) % 2];
        const target = staging.mips[i % 2];
        device.queue.writeBuffer(
          uniformBuffer,
          0,
          new Uint32Array([...levelSize, rowBytes(levelSize[0]) / 4, rowBytes(levelSize[0] * 2) / 4, 0, 0, 0])
        );
        const mip = encoder.beginComputePass({ timestampWrites: timer?.pass('bake') });
        mip.setPipeline(downsamplePipeline);
        mip.setBindGroup(0, group(downsamplePipeline, [uniformBuffer, source, target]));
        mip.dispatchWorkgroups(Math.ceil(levelSize[0] / 16), Math.ceil(levelSize[1] / 4), Math.ceil(levelSize[2] / 4));
        mip.end();
        encoder.copyBufferToTexture(
          { buffer: target, bytesPerRow: rowBytes(levelSize[0]), rowsPerImage: levelSize[1] },
          { texture: atlasTexture, mipLevel: level, origin: texel.map((t) => t >> level) },
          levelSize
        );
      });
      timer?.collect(encoder);
      device.queue.submit([encoder.finish()]);

      // The last bake of the growth keeps nothing; a stretched cloud makes a new shape and starts over.
      if (cloud.growth >= 1) {
        cached.buffer.destroy();
        shapes.delete(cloud.id);
      }
    },

    /** Drops a removed cloud's shape field. */
    forget(cloudId: number) {
      shapes.get(cloudId)?.buffer.destroy();
      shapes.delete(cloudId);
    }
  };

  /** Records the shape passes: the support's sharp and blended fields, then the billows into `result`. */
  function encodeShape(
    encoder: GPUCommandEncoder,
    shape: CloudShape,
    grid: ReturnType<typeof sphereGrid>,
    size: [number, number, number],
    result: GPUBuffer
  ) {
    const count = size[0] * size[1] * size[2];
    const spheres = ensureSphereBuffers(grid.items.length, shape.spheres.length);
    device.queue.writeBuffer(spheres.spheres, 0, shape.spheres);
    device.queue.writeBuffer(spheres.heads, 0, Uint32Array.from(shape.heads));
    device.queue.writeBuffer(spheres.start, 0, grid.start);
    device.queue.writeBuffer(spheres.list, 0, grid.items);
    if (!support || support.sharp.size < count * 4) {
      support?.sharp.destroy();
      support?.blended.destroy();
      support = { sharp: storage(count * 4), blended: storage(count * 4) };
    }

    const { sharp, blended } = support;
    const groups = [Math.ceil(size[0] / 4), size[1] / 4, size[2] / 4] as const;
    const pass = encoder.beginComputePass({ timestampWrites: timer?.pass('bake') });
    pass.setPipeline(supportPipeline);
    pass.setBindGroup(
      0,
      group(supportPipeline, [params, fieldBuffer, sharp, blended, spheres.spheres, spheres.start, spheres.list, spheres.heads])
    );
    pass.dispatchWorkgroups(...groups);
    pass.setPipeline(billowPipeline);
    pass.setBindGroup(0, group(billowPipeline, [params, sharp, blended, result]));
    pass.dispatchWorkgroups(...groups);
    pass.end();
  }

  /** The staging buffers, grown to hold `bytes` of packed voxels. */
  function ensureBuffers(bytes: number) {
    if (buffers && buffers.bytes >= bytes) {
      return buffers;
    }

    for (const buffer of buffers ? [buffers.voxels, ...buffers.mips] : []) {
      buffer.destroy();
    }

    buffers = {
      bytes,
      voxels: storage(bytes, GPUBufferUsage.COPY_SRC),
      // A level is an eighth of the one above it, so the first one bounds both.
      mips: [0, 1].map(() => storage(Math.ceil(bytes / 4), GPUBufferUsage.COPY_SRC))
    };
    return buffers;
  }

  /** The sphere buffers, grown to hold `items` grid entries and `floats` sphere floats. */
  function ensureSphereBuffers(items: number, floats: number) {
    if (sphereBuffers && sphereBuffers.items >= items && sphereBuffers.spheres.size >= floats * 4) {
      return sphereBuffers;
    }

    for (const buffer of sphereBuffers
      ? [sphereBuffers.spheres, sphereBuffers.heads, sphereBuffers.start, sphereBuffers.list]
      : []) {
      buffer.destroy();
    }

    const grownItems = Math.max(items, sphereBuffers?.items ?? 0) * 2;
    sphereBuffers = {
      items: grownItems,
      spheres: storage(Math.max(floats, MAX_SPHERE_FLOATS) * 4),
      heads: storage(Math.max(floats, MAX_SPHERE_FLOATS)),
      start: storage((MAX_GRID_CELLS + 1) * 4),
      list: storage(grownItems * 4)
    };
    return sphereBuffers;
  }

  function group(owner: GPUComputePipeline, resources: GPUBuffer[]) {
    return device.createBindGroup({
      layout: owner.getBindGroupLayout(0),
      entries: resources.map((buffer, binding) => ({ binding, resource: { buffer } }))
    });
  }
}

/** Sphere floats the bake's sphere buffer starts out holding. */
const MAX_SPHERE_FLOATS = 8192 * 4;

/** Most cells of a shape's sphere grid: `SPHERE_GRID` per axis. */
const SPHERE_GRID = 32;
const MAX_GRID_CELLS = SPHERE_GRID ** 3;

const sphereGrids = new WeakMap<CloudShape, ReturnType<typeof buildSphereGrid>>();

/** The shape's sphere grid for the bake, built once per shape. */
function sphereGrid(shape: CloudShape) {
  let grid = sphereGrids.get(shape);
  if (!grid) {
    grid = buildSphereGrid(shape);
    sphereGrids.set(shape, grid);
  }

  return grid;
}

/**
 * A uniform grid of up to `SPHERE_GRID` cells per axis over the shape's volume, listing for each
 * cell the spheres whose bounds, widened by how far they blend and by the band outside the support
 * the shape passes read (`SUPPORT_BAND`), reach into it: `items[start[i]..start[i + 1]]` for cell `i`. A stretched shape's spheres are ellipsoids in the
 * volume; their bounds follow.
 */
function buildSphereGrid(shape: CloudShape) {
  const { halfExtent, spheres } = shape;
  const toVolume = invertMat3(shape.unstretch);
  // Half the bounds of a unit sphere mapped into the volume: the lengths of the map's rows.
  const spread = [0, 1, 2].map((row) => Math.hypot(toVolume[row], toVolume[row + 3], toVolume[row + 6]));
  const cell = Math.max((Math.max(...halfExtent) * 2) / SPHERE_GRID, VOXEL_METERS * 4);
  const size = halfExtent.map((half) => Math.max(1, Math.ceil((half * 2) / cell))) as [number, number, number];
  const origin = halfExtent.map((half) => -half) as [number, number, number];
  const count = size[0] * size[1] * size[2];
  const ranges: [number, number][][] = [];
  const start = new Uint32Array(count + 1);
  for (let i = 0; i < spheres.length; i += 4) {
    const center = mulMat3Vec(toVolume, [spheres[i], spheres[i + 1], spheres[i + 2]]);
    // The shape passes read the support's distance a band outside its spheres, through the warp.
    const reach = spheres[i + 3] * (1 + BODY_BLEND) + SUPPORT_BAND;
    const range = [0, 1, 2].map((axis): [number, number] => [
      Math.max(0, Math.floor((center[axis] - reach * spread[axis] - origin[axis]) / cell)),
      Math.min(size[axis] - 1, Math.floor((center[axis] + reach * spread[axis] - origin[axis]) / cell))
    ]);
    ranges.push(range);
    forCells(range, (index) => start[index + 1]++);
  }

  for (let i = 0; i < count; i++) {
    start[i + 1] += start[i];
  }

  const items = new Uint32Array(Math.max(1, start[count]));
  const fill = start.slice(0, count);
  ranges.forEach((range, sphere) => forCells(range, (index) => (items[fill[index]++] = sphere)));
  return { origin, cell, size, start, items };

  function forCells([[x0, x1], [y0, y1], [z0, z1]]: [number, number][], visit: (index: number) => void) {
    for (let z = z0; z <= z1; z++) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          visit((z * size[1] + y) * size[0] + x);
        }
      }
    }
  }
}
