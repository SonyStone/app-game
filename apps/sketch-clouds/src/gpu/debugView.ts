import type { Cloud } from '../scene/cloud';
import { fieldDistance, type CloudShape } from '../scene/cloudShape';
import { determinant, invertMat3, mulMat3, mulMat3Vec } from '../scene/vec3';
import { ATLAS_CELLS } from './atlas';
import { CONDENSE_PATCHINESS, CONDENSE_TIME } from './bakeShader';
import {
  DEBUG_CUBE_BYTES,
  DEBUG_SPHERE_BYTES,
  debugCubesShader,
  debugDrawShader,
  MAX_DEBUG_CUBES,
  MAX_DEBUG_SPHERES
} from './debugShader';

/**
 * The generation debug view: a compute pass that lists the clouds' occupied majorant cells, and a
 * canvas pass that draws them as translucent boxes together with every cloud's spheres over black
 * (see `debugShader`). It reads the same frame and cloud records as the view, so it shows each cloud
 * as baked this frame, growth included.
 */
export function createDebugView(
  device: GPUDevice,
  format: GPUTextureFormat,
  scene: { layout: GPUBindGroupLayout; frame: GPUBuffer; clouds: GPUBuffer }
) {
  const draws = device.createBuffer({
    label: 'debug draws',
    size: 16,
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
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  });

  const buildLayout = device.createBindGroupLayout({
    entries: [0, 1].map((binding) => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      buffer: { type: 'storage' as const }
    }))
  });
  const cubeBuild = device.createComputePipeline({
    label: 'debug cubes',
    layout: device.createPipelineLayout({ bindGroupLayouts: [scene.layout, buildLayout] }),
    compute: { module: device.createShaderModule({ code: debugCubesShader }), entryPoint: 'main' }
  });
  const buildGroup = device.createBindGroup({
    layout: buildLayout,
    entries: [draws, cubes].map((buffer, binding) => ({ binding, resource: { buffer } }))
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
     * Records the cube pass into `encoder`, timed as `timestamps` asks, and draws the cubes and
     * spheres into `target`. `clouds` are the clouds uploaded this frame, in the same order; the
     * frame and cloud records must be written before the encoder is submitted.
     */
    encode(
      encoder: GPUCommandEncoder,
      sceneGroup: GPUBindGroup,
      clouds: readonly Cloud[],
      target: GPUTextureView,
      timestamps?: GPUComputePassTimestampWrites
    ) {
      device.queue.writeBuffer(draws, 0, new Uint32Array([36, 0, 0, 0]));
      const sphereCount = writeSpheres(clouds);

      const build = encoder.beginComputePass({ timestampWrites: timestamps });
      if (clouds.length > 0) {
        build.setPipeline(cubeBuild);
        build.setBindGroup(0, sceneGroup);
        build.setBindGroup(1, buildGroup);
        build.dispatchWorkgroups(ATLAS_CELLS[0] / 4, ATLAS_CELLS[1] / 4, (ATLAS_CELLS[2] / 4) * clouds.length);
      }

      build.end();

      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }]
      });
      pass.setBindGroup(0, drawGroup);
      pass.setPipeline(cubeDraw);
      pass.drawIndirect(draws, 0);
      if (sphereCount > 0) {
        pass.setPipeline(sphereDraw);
        pass.draw(6, sphereCount);
      }

      pass.end();
    },

    destroy() {
      draws.destroy();
      cubes.destroy();
      spheres.destroy();
    }
  };

  /** Uploads every cloud's spheres in world space and returns how many there are. */
  function writeSpheres(clouds: readonly Cloud[]) {
    const total = Math.min(
      MAX_DEBUG_SPHERES,
      clouds.reduce((sum, cloud) => sum + cloud.shape.spheres.length / 4, 0)
    );
    const data = new Float32Array(total * (DEBUG_SPHERE_BYTES / 4));
    let count = 0;
    for (const cloud of clouds) {
      const { spheres: generated } = cloud.shape;
      const order = condenseOrder(cloud.shape);
      // Generated meters to world offsets: undo the settled stretch, then the cloud's basis.
      const toWorld = mulMat3(cloud.basis, invertMat3(cloud.shape.unstretch));
      const scale = Math.cbrt(Math.abs(determinant(toWorld)));
      const base = cloud.center[1] + mulMat3Vec(cloud.basis, [0, cloud.shape.baseY, 0])[1];
      for (let i = 0; i < generated.length && count < total; i += 4, count++) {
        const world = mulMat3Vec(toWorld, [generated[i], generated[i + 1], generated[i + 2]]);
        const start = (1 - CONDENSE_TIME) * order[i / 4];
        const t = Math.min(1, Math.max(0, (cloud.growth - start) / CONDENSE_TIME));
        data.set(
          [
            world[0] + cloud.center[0],
            world[1] + cloud.center[1],
            world[2] + cloud.center[2],
            generated[i + 3] * scale
          ],
          count * 8
        );
        data[count * 8 + 4] = t * t * (3 - 2 * t);
        data[count * 8 + 5] = cloud.shape.levels[i / 4];
        data[count * 8 + 6] = base;
      }
    }

    device.queue.writeBuffer(spheres, 0, data);
    return count;
  }
}

const condenseOrders = new WeakMap<CloudShape, Float32Array>();

/**
 * When each sphere condenses, in [0, 1], like the bake's `condensed` at the sphere's center: by its
 * depth inside the outline mixed with a per-sphere hash in place of the bake's blotchy noise.
 */
function condenseOrder(shape: CloudShape) {
  let order = condenseOrders.get(shape);
  if (!order) {
    const { spheres, field, plane } = shape;
    order = new Float32Array(spheres.length / 4);
    for (let i = 0; i < order.length; i++) {
      const depth = fieldDistance(field, spheres[i * 4], spheres[i * 4 + (plane === 'wall' ? 1 : 2)]);
      const noise = (Math.imul(i + shape.seed, 0x9e3779b1) >>> 0) / 4294967296;
      const inside = Math.min(1, depth / Math.max(field.deepest, field.cell));
      order[i] = inside + (noise - inside) * CONDENSE_PATCHINESS;
    }

    condenseOrders.set(shape, order);
  }

  return order;
}
