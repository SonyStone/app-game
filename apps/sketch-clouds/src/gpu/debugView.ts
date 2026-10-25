import type { Cloud } from '../scene/cloud';
import { LOBE_OCTAVE, MAJORANT_GRID } from './bakeShader';
import {
  DEBUG_CUBE_BYTES,
  DEBUG_SPHERE_BYTES,
  DEBUG_SPHERE_GROUP,
  debugBuildShader,
  debugDrawShader,
  MAX_DEBUG_CUBES,
  MAX_DEBUG_SPHERES
} from './debugShader';

/**
 * The generation debug view: a compute pass that lists the clouds' occupied majorant cells and
 * surface lobes, and a canvas pass that draws them as translucent boxes and spheres over black (see
 * `debugShader`). It reads the same frame and cloud records as the view, so it shows each cloud as
 * baked this frame, growth included.
 */
export function createDebugView(
  device: GPUDevice,
  format: GPUTextureFormat,
  scene: { layout: GPUBindGroupLayout; frame: GPUBuffer; clouds: GPUBuffer }
) {
  const draws = device.createBuffer({
    label: 'debug draws',
    size: 32,
    usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  });
  const cubes = device.createBuffer({
    label: 'debug cubes',
    size: MAX_DEBUG_CUBES * DEBUG_CUBE_BYTES,
    usage: GPUBufferUsage.STORAGE
  });
  const spheres = device.createBuffer({
    label: 'debug spheres',
    size: MAX_DEBUG_SPHERES * DEBUG_SPHERE_BYTES,
    usage: GPUBufferUsage.STORAGE
  });

  const buildLayout = device.createBindGroupLayout({
    entries: [0, 1, 2].map((binding) => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      buffer: { type: 'storage' as const }
    }))
  });
  const buildModule = device.createShaderModule({ code: debugBuildShader });
  const buildPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [scene.layout, buildLayout] });
  const cubeBuild = device.createComputePipeline({
    label: 'debug cubes',
    layout: buildPipelineLayout,
    compute: { module: buildModule, entryPoint: 'cubesMain' }
  });
  const sphereBuild = device.createComputePipeline({
    label: 'debug spheres',
    layout: buildPipelineLayout,
    compute: { module: buildModule, entryPoint: 'spheresMain' }
  });
  const buildGroup = device.createBindGroup({
    layout: buildLayout,
    entries: [draws, cubes, spheres].map((buffer, binding) => ({ binding, resource: { buffer } }))
  });

  const drawLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }
    ]
  });
  const drawGroup = device.createBindGroup({
    layout: drawLayout,
    entries: [scene.frame, scene.clouds, cubes, spheres].map((buffer, binding) => ({ binding, resource: { buffer } }))
  });
  const drawModule = device.createShaderModule({ code: debugDrawShader });
  const drawPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [drawLayout] });
  const blend: GPUBlendState = {
    color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
  };
  const [cubeDraw, sphereDraw] = (['cube', 'sphere'] as const).map((shape) =>
    device.createRenderPipeline({
      label: `debug ${shape}s`,
      layout: drawPipelineLayout,
      vertex: { module: drawModule, entryPoint: `${shape}Vertex` },
      fragment: { module: drawModule, entryPoint: `${shape}Fragment`, targets: [{ format, blend }] },
      primitive: { topology: 'triangle-list' }
    })
  );

  return {
    /**
     * Records the build pass into `encoder`, timed as `timestamps` asks, and draws the result into
     * `target`. `clouds` are the clouds uploaded this frame; the frame and cloud records must be
     * written before the encoder is submitted.
     */
    encode(
      encoder: GPUCommandEncoder,
      sceneGroup: GPUBindGroup,
      clouds: readonly Cloud[],
      target: GPUTextureView,
      timestamps?: GPUComputePassTimestampWrites
    ) {
      device.queue.writeBuffer(draws, 0, new Uint32Array([36, 0, 0, 0, 6, 0, 0, 0]));
      // The finer lobe octave has the most cells per axis; one invocation covers a column of them.
      const columns = Math.max(
        1,
        ...clouds.map((cloud) => Math.max(cloud.shape.halfExtent[0], cloud.shape.halfExtent[2]) / cloud.shape.radius)
      );
      const groups = Math.ceil((Math.ceil(columns * 2 * LOBE_OCTAVE) + 2) / DEBUG_SPHERE_GROUP);

      const build = encoder.beginComputePass({ timestampWrites: timestamps });
      if (clouds.length > 0) {
        build.setBindGroup(0, sceneGroup);
        build.setBindGroup(1, buildGroup);
        build.setPipeline(cubeBuild);
        build.dispatchWorkgroups(MAJORANT_GRID / 4, MAJORANT_GRID / 4, (MAJORANT_GRID / 4) * clouds.length);
        build.setPipeline(sphereBuild);
        build.dispatchWorkgroups(groups, groups, clouds.length * 2);
      }

      build.end();

      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }]
      });
      pass.setBindGroup(0, drawGroup);
      pass.setPipeline(cubeDraw);
      pass.drawIndirect(draws, 0);
      pass.setPipeline(sphereDraw);
      pass.drawIndirect(draws, 16);
      pass.end();
    },

    destroy() {
      draws.destroy();
      cubes.destroy();
      spheres.destroy();
    }
  };
}
