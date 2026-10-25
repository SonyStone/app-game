import type { CameraFrame } from '../scene/camera';
import { worldToVolume, type Cloud } from '../scene/cloud';
import { ATLAS_SLOTS, createAtlas, MAX_CLOUDS, slotOrigin } from './atlas';
import { bakeShader, MAJORANT_GRID, majorantShader, MAX_BAKE_PUFFS, VOLUME_RESOLUTION } from './bakeShader';
import { displayShader } from './displayShader';
import { createGpuTimer } from './gpuTimer';
import { CLOUD_FLOATS, FRAME_FLOATS, traceShader } from './traceShader';

/** Light and quality settings the panel edits. */
export type RenderSettings = {
  /** Scattering events per path before it ends. */
  bounces: number;
  /** Extinction multiplier; 1 is 0.08 per meter in the cloud core. */
  density: number;
  /** Sun height above the horizon, in degrees. */
  sunElevation: number;
  /** Sun direction around the vertical axis, in degrees; 0 is −z. */
  sunAzimuth: number;
  /** Trace resolution as a fraction of the canvas' CSS pixels. */
  resolution: number;
};

/** What one call to `render` traces. */
export type RenderInput = {
  frame: CameraFrame;
  clouds: readonly Cloud[];
  /** Growth of each cloud in [0, 1], by index into `clouds`. */
  grow: readonly number[];
  settings: RenderSettings;
  /** Trace size scale on top of `settings.resolution`; below 1 while the scene moves. */
  interactiveScale: number;
  /** Drops the accumulated samples before tracing. */
  reset: boolean;
  /** Samples to add this frame; 0 only presents. */
  passes: number;
};

/** Thrown when the browser or GPU cannot run the renderer; the message is meant for the user. */
export class WebGpuUnavailableError extends Error {}

/**
 * Sets up WebGPU on `canvas` and returns the cloud renderer: per-cloud density bakes into a shared
 * atlas, a progressive path tracer, and the display pass. Throws `WebGpuUnavailableError` when
 * WebGPU is missing. Call `destroy` to release the device.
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
  const context = canvas.getContext('webgpu');
  if (!context) {
    throw new WebGpuUnavailableError('Could not create a WebGPU canvas context.');
  }

  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const timer = createGpuTimer(device);
  const atlas = createAtlas(device);
  const majorants = device.createBuffer({
    label: 'majorants',
    size: MAX_CLOUDS * MAJORANT_GRID ** 3 * 4,
    usage: GPUBufferUsage.STORAGE
  });
  const bake = createBakePass(device, atlas.texture, majorants);
  const frameBuffer = device.createBuffer({
    size: FRAME_FLOATS * 4,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
  });
  const cloudBuffer = device.createBuffer({
    size: MAX_CLOUDS * CLOUD_FLOATS * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  });
  const displayBuffer = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const tracePipeline = device.createComputePipeline({
    label: 'trace',
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: traceShader }), entryPoint: 'main' }
  });
  const displayModule = device.createShaderModule({ code: displayShader });
  const displayPipeline = device.createRenderPipeline({
    label: 'display',
    layout: 'auto',
    vertex: { module: displayModule, entryPoint: 'vertexMain' },
    fragment: { module: displayModule, entryPoint: 'fragmentMain', targets: [{ format }] },
    primitive: { topology: 'triangle-list' }
  });

  let accum: { buffer: GPUBuffer; trace: GPUBindGroup; display: GPUBindGroup; capacity: number } | undefined;
  let traceWidth = 0;
  let traceHeight = 0;
  let samples = 0;
  let seed = 1;

  return {
    /** Bakes the cloud's density into its atlas slot; returns `false` when every slot is taken. */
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

    /** Traces `input.passes` samples into the accumulation and shows the result; returns the sample count. */
    render(input: RenderInput) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvasWidth = Math.max(1, Math.round(input.frame.width * dpr));
      const canvasHeight = Math.max(1, Math.round(input.frame.height * dpr));
      if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) {
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
      }

      const traceScale = input.settings.resolution * input.interactiveScale;
      const width = Math.max(8, Math.round(input.frame.width * traceScale));
      const height = Math.max(8, Math.round(input.frame.height * traceScale));
      const bindings = ensureAccum(width * height);
      if (input.reset || width !== traceWidth || height !== traceHeight) {
        samples = 0;
        traceWidth = width;
        traceHeight = height;
      }

      const cloudCount = writeClouds(input);
      for (let pass = 0; pass < input.passes; pass++) {
        device.queue.writeBuffer(frameBuffer, 0, frameData(input, cloudCount, width, height, samples, seed++));
        const last = pass === input.passes - 1;
        const encoder = device.createCommandEncoder();
        const compute = encoder.beginComputePass({ timestampWrites: timer?.writes(pass === 0, last) });
        compute.setPipeline(tracePipeline);
        compute.setBindGroup(0, bindings.trace);
        compute.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
        compute.end();
        if (last) {
          timer?.collect(encoder, input.passes);
        }

        device.queue.submit([encoder.finish()]);
        samples++;
      }

      const display = new ArrayBuffer(32);
      new Uint32Array(display, 0, 2).set([width, height]);
      new Float32Array(display, 8, 3).set([canvasWidth, canvasHeight, EXPOSURE]);
      device.queue.writeBuffer(displayBuffer, 0, display);
      const encoder = device.createCommandEncoder();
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
      return samples;
    },

    /** Resolves when the GPU has finished the submitted work; used to pace samples per frame. */
    idle() {
      return device.queue.onSubmittedWorkDone();
    },

    /** Measured GPU milliseconds per traced sample; `undefined` without timestamp queries. */
    gpuMsPerSample() {
      return timer?.latest();
    },

    destroy() {
      accum?.buffer.destroy();
      atlas.texture.destroy();
      device.destroy();
    }
  };

  /** The accumulation buffer, grown to hold `pixels` and bound to both passes. */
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
      trace: device.createBindGroup({
        layout: tracePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: frameBuffer } },
          { binding: 1, resource: { buffer: cloudBuffer } },
          { binding: 2, resource: atlas.texture.createView() },
          { binding: 3, resource: sampler },
          { binding: 4, resource: { buffer } },
          { binding: 5, resource: { buffer: majorants } }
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
    samples = 0;
    return accum;
  }

  /** Uploads the records of the clouds that have a baked volume and returns how many there are. */
  function writeClouds({ clouds, grow }: RenderInput) {
    const buffer = new ArrayBuffer(MAX_CLOUDS * CLOUD_FLOATS * 4);
    const data = new Float32Array(buffer);
    const slots = new Uint32Array(buffer);
    let count = 0;
    clouds.forEach((cloud, index) => {
      const slot = atlas.slotOf(cloud.id);
      if (slot === undefined || count >= MAX_CLOUDS) {
        return;
      }

      const m = worldToVolume(cloud);
      const origin = slotOrigin(slot).map((texel, axis) => texel / (ATLAS_SLOTS[axis] * VOLUME_RESOLUTION));
      data.set(
        [...cloud.center, grow[index] ?? 1, m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, ...origin],
        count * CLOUD_FLOATS
      );
      slots[count * CLOUD_FLOATS + 19] = slot;
      count++;
    });
    device.queue.writeBuffer(cloudBuffer, 0, data);
    return count;
  }
}

/** The renderer returned by `createRenderer`. */
export type Renderer = Awaited<ReturnType<typeof createRenderer>>;

/** Packs the `Frame` uniform of the trace shader. */
function frameData(
  input: RenderInput,
  cloudCount: number,
  width: number,
  height: number,
  sampleIndex: number,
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
  u[15] = sampleIndex;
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
  return data;
}

/** Brightness scale applied before tone mapping. */
const EXPOSURE = 1.6;
/** Extinction per meter in the cloud core at density 1. */
const SIGMA = 0.08;
/** Haze extinction per meter at sea level; it thins out with height. */
const FOG_DENSITY = 1.4e-4;
const SUN_COLOR = [6, 5.6, 5.1];
const ZENITH = [0.014, 0.042, 0.15];
const HORIZON = [0.34, 0.32, 0.33];
const GROUND_ALBEDO = [0.012, 0.022, 0.045];

/**
 * The compute passes that turn puffs into a density volume, copy it into an atlas slot and reduce it
 * to the slot's majorant grid.
 */
function createBakePass(device: GPUDevice, atlasTexture: GPUTexture, majorants: GPUBuffer) {
  const pipeline = device.createComputePipeline({
    label: 'bake',
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: bakeShader }), entryPoint: 'main' }
  });
  const params = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const puffs = device.createBuffer({
    size: MAX_BAKE_PUFFS * 16,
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
      { binding: 1, resource: { buffer: puffs } },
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

  return {
    run(cloud: Cloud, slot: number) {
      const { shape } = cloud;
      const count = Math.min(shape.puffs.length, MAX_BAKE_PUFFS);
      const puffData = new Float32Array(count * 4);
      shape.puffs.slice(0, count).forEach((puff, i) => puffData.set([...puff.center, puff.radius], i * 4));
      device.queue.writeBuffer(puffs, 0, puffData);

      const voxelSize = (Math.max(...shape.halfExtent) * 2) / VOLUME_RESOLUTION;
      const data = new ArrayBuffer(48);
      const f = new Float32Array(data);
      new Uint32Array(data)[3] = count;
      f.set(
        shape.halfExtent.map((h) => -h),
        0
      );
      f.set([...shape.halfExtent.map((h) => h * 2), shape.radius], 4);
      f.set(
        [shape.baseY, (shape.seed % 1000) / 1000, Math.max(shape.radius * 0.04, voxelSize * 1.5), shape.radius * 0.12],
        8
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
      device.queue.submit([encoder.finish()]);
    }
  };
}
