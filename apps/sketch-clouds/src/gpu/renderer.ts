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
import { createDetailNoise } from './detailNoise';
import { displayShader } from './displayShader';
import { createGpuTimer } from './gpuTimer';
import { gatherShader, resolveShader, sunShader } from './lightShader';
import { CLOUD_FLOATS, FRAME_FLOATS, LIGHT_RESOLUTION } from './sceneShader';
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
  /** Recomputes the sun transmittance and restarts the light estimate. */
  lightReset: boolean;
  /** Paths to add to every light voxel this frame; 0 leaves the light cache alone. */
  lightPaths: number;
  /** Restarts the view's anti-aliasing average. */
  viewReset: boolean;
  /** Frames the view average keeps; older ones fade out, so a short history follows a changing light. */
  viewHistory: number;
  /** Whether to march the view this frame; otherwise only the last image is shown again. */
  traceView: boolean;
};

/** Progress after a `render` call. */
export type RenderProgress = {
  /** Paths averaged into every light voxel since the light last changed. */
  lightSamples: number;
  /** Jittered view frames averaged since the view last changed. */
  viewSamples: number;
  /** View size in pixels. */
  width: number;
  height: number;
};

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
  const bake = createBakePass(device, atlas.texture, majorants);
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
  const sunPass = computePass(device, sceneLayout, sunShader, [{ buffer: { type: 'storage' } }], [light.sun]);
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
  let lightSamples = 0;
  let seed = 1;

  return {
    /**
     * Bakes the cloud's density into its atlas slot as far as it has condensed (`Cloud.growth`);
     * returns `false` when every slot is taken.
     */
    bake(cloud: Cloud) {
      const slot = atlas.claim(cloud.id);
      if (slot === undefined) {
        return false;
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

      if (input.lightReset) {
        lightSamples = 0;
      }

      const cloudCount = writeClouds(input);
      device.queue.writeBuffer(
        frameBuffer,
        0,
        frameData(input, cloudCount, width, height, viewSamples, input.lightReset, seed++)
      );

      const passes: ((pass: GPUComputePassEncoder) => void)[] = [];
      const lightGroups = [LIGHT_RESOLUTION / 4, LIGHT_RESOLUTION / 4, (LIGHT_RESOLUTION / 4) * cloudCount] as const;
      if (input.lightPaths > 0 && cloudCount > 0) {
        if (input.lightReset) {
          passes.push((pass) => sunPass.run(pass, scene, ...lightGroups));
          passes.push((pass) => resolvePass.run(pass, scene, ...lightGroups));
        }

        passes.push((pass) => gatherPass.run(pass, scene, ...lightGroups));
        passes.push((pass) => resolvePass.run(pass, scene, ...lightGroups));
        lightSamples += input.lightPaths;
      }

      if (input.traceView) {
        passes.push((pass) => {
          pass.setPipeline(viewPipeline);
          pass.setBindGroup(0, scene);
          pass.setBindGroup(1, bindings.view);
          pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
        });
        viewSamples++;
      }

      const encoder = device.createCommandEncoder();
      passes.forEach((record, i) => {
        const pass = encoder.beginComputePass({ timestampWrites: timer?.writes(i === 0, i === passes.length - 1) });
        record(pass);
        pass.end();
      });
      timer?.collect(encoder, passes.length > 0 ? 1 : 0);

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

    /** Measured GPU milliseconds of the last measured frame's compute work; `undefined` without timestamp queries. */
    gpuMilliseconds() {
      return timer?.latest();
    },

    destroy() {
      accum?.buffer.destroy();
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

  /** Uploads the records of the clouds that have a baked volume and returns how many there are. */
  function writeClouds({ clouds }: RenderInput) {
    const buffer = new ArrayBuffer(MAX_CLOUDS * CLOUD_FLOATS * 4);
    const data = new Float32Array(buffer);
    const slots = new Uint32Array(buffer);
    let count = 0;
    clouds.forEach((cloud) => {
      const slot = atlas.slotOf(cloud.id);
      if (slot === undefined || count >= MAX_CLOUDS) {
        return;
      }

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
      count++;
    });
    device.queue.writeBuffer(cloudBuffer, 0, data);
    return count;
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
  const sum = device.createBuffer({ label: 'light sums', size: voxels * 16, usage: GPUBufferUsage.STORAGE });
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
  width: number,
  height: number,
  viewSample: number,
  lightReset: boolean,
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
  u[38] = lightReset ? 1 : 0;
  u[39] = input.lightPaths;
  // The first view frame samples pixel centers; later ones spread over the pixel for anti-aliasing.
  f.set(viewSample === 0 ? [0.5, 0.5] : [halton(viewSample, 2), halton(viewSample, 3)], 40);
  f[42] = input.viewHistory;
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

/** Lobe radii the detail noise spans before it repeats; its finest octave is 1/16 of that. */
const DETAIL_TILE = 4;
/** Density scale of a cloud the moment it is drawn; it rises geometrically to 1 as it grows. */
const YOUNG_DENSITY = 0.05;
/** Depth of the soft surface the bake leaves for the detail noise to erode, in lobe radii. */
const BAKE_BAND = 0.8;
/** Deepest crease the bake's Worley lobes carve into the body, in lobe radii. */
const BAKE_LOBES = 1;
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
function createBakePass(device: GPUDevice, atlasTexture: GPUTexture, majorants: GPUBuffer) {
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
      f.set([shape.baseY, (shape.seed % 1000) / 1000], 14);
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
      const pass = encoder.beginComputePass();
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
        const mip = encoder.beginComputePass();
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
      device.queue.submit([encoder.finish()]);
    }
  };
}
