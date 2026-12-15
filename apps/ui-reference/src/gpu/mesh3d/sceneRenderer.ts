import type { GpuContext } from '@app-game/solid-gpu/gpu/context';
import type { ViewOrientation } from '@app-game/solid-view-cube';
import { onCleanup } from 'solid-js';
import tgpu, { d, std } from 'typegpu';
import type { GpuViewport } from '../GpuView';
import { add, createViewportCamera, cross, normalize, scale, subtract, type Vec3 } from './viewportCamera';

/** Draws a Z-up editor grid and lit objects with the complete ViewCube camera frame, including roll. */
export function createViewportRenderer(gpu: GpuContext) {
  const { root, device, context, format } = gpu;
  const camera = root.createUniform(Camera);
  const vertices = root.createReadonly(d.arrayOf(Vertex, maxVertices));

  const vertex = tgpu.vertexFn({
    in: { index: d.builtin.vertexIndex },
    out: { position: d.builtin.position, normal: d.vec3f, color: d.vec4f, lit: d.f32 }
  })((input) => {
    'use gpu';
    const item = vertices.$[input.index]!;
    const world = d.vec4f(item.position.xyz, 1);
    const clip = d.vec4f(
      std.dot(camera.$.row0, world),
      std.dot(camera.$.row1, world),
      std.dot(camera.$.row2, world),
      std.dot(camera.$.row3, world)
    );
    return { position: clip, normal: item.normal.xyz, color: item.color, lit: item.normal.w };
  });

  const fragment = tgpu.fragmentFn({
    in: { normal: d.vec3f, color: d.vec4f, lit: d.f32 },
    out: d.vec4f
  })((input) => {
    'use gpu';
    const diffuse = std.max(std.dot(std.normalize(input.normal), camera.$.light.xyz), 0);
    const shade = std.mix(1, 0.58 + 0.42 * diffuse, input.lit);
    return d.vec4f(std.mul(input.color.xyz, shade * input.color.w), input.color.w);
  });

  const pipeline = root.createRenderPipeline({
    vertex,
    fragment,
    targets: {
      format,
      blend: {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
      }
    },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less-equal' },
    multisample: { count: samples }
  });

  const data = new Float32Array(maxVertices * floatsPerVertex);
  const mesh = createMesh(data);
  buildScene(mesh);
  device.queue.writeBuffer(root.unwrap(vertices.buffer), 0, data, 0, mesh.count * floatsPerVertex);
  let targets: { width: number; height: number; color: GPUTexture; depth: GPUTexture } | undefined;

  onCleanup(() => {
    targets?.color.destroy();
    targets?.depth.destroy();
    vertices.buffer.destroy();
    camera.buffer.destroy();
  });

  return (frame: ViewOrientation, view: GpuViewport) => {
    const width = Math.round(view.width * view.pixelRatio);
    const height = Math.round(view.height * view.pixelRatio);
    if (targets?.width !== width || targets.height !== height) {
      targets?.color.destroy();
      targets?.depth.destroy();
      const texture = (textureFormat: GPUTextureFormat) =>
        device.createTexture({
          size: [width, height],
          format: textureFormat,
          sampleCount: samples,
          usage: GPUTextureUsage.RENDER_ATTACHMENT
        });
      targets = { width, height, color: texture(format), depth: texture('depth24plus') };
    }

    const view3d = createViewportCamera(frame, view.width, view.height);
    const [row0, row1, row2, row3] = view3d.rows;
    camera.write({
      row0: d.vec4f(...row0),
      row1: d.vec4f(...row1),
      row2: d.vec4f(...row2),
      row3: d.vec4f(...row3),
      light: d.vec4f(...normalize([0.45, -0.7, 0.85]), 0)
    });

    const encoder = device.createCommandEncoder();
    const colorView = targets.color.createView();
    const depthView = targets.depth.createView();
    const scenePass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: colorView,
          resolveTarget: context.getCurrentTexture().createView(),
          clearValue: background,
          loadOp: 'clear',
          storeOp: 'discard'
        }
      ],
      depthStencilAttachment: { view: depthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' }
    });
    pipeline.with(scenePass).draw(mesh.count);
    scenePass.end();

    device.queue.submit([encoder.finish()]);
  };
}

const Vertex = d.struct({ position: d.vec4f, normal: d.vec4f, color: d.vec4f });
const Camera = d.struct({ row0: d.vec4f, row1: d.vec4f, row2: d.vec4f, row3: d.vec4f, light: d.vec4f });
const floatsPerVertex = 12;
const maxVertices = 24_000;
const samples = 4;
const background = { r: 0.93, g: 0.93, b: 0.92, a: 1 };

type Color = readonly [number, number, number, number];
type Mesh = ReturnType<typeof createMesh>;

/** Asymmetric objects make face, edge, orbit and roll changes visible. */
function buildScene(mesh: Mesh) {
  const floorZ = -0.4;
  for (let line = -8; line <= 8; line++) {
    const at = line * 0.5;
    const color: Color = line === 0 ? [0.68, 0.68, 0.66, 1] : [0.81, 0.81, 0.79, 1];
    const h = line === 0 ? 0.012 : 0.006;
    mesh.flat([at - h, -4, floorZ], [at + h, -4, floorZ], [at + h, 4, floorZ], [at - h, 4, floorZ], color);
    mesh.flat([-4, at - h, floorZ], [4, at - h, floorZ], [4, at + h, floorZ], [-4, at + h, floorZ], color);
  }

  const x = -0.7,
    y = -0.3,
    h = 0.5,
    bottom = floorZ,
    top = 0.6;
  const color: Color = [0.78, 0.77, 0.75, 1];
  mesh.lit([x - h, y - h, top], [x + h, y - h, top], [x + h, y + h, top], [x - h, y + h, top], color);
  mesh.lit([x - h, y - h, bottom], [x + h, y - h, bottom], [x + h, y - h, top], [x - h, y - h, top], color);
  mesh.lit([x + h, y - h, bottom], [x + h, y + h, bottom], [x + h, y + h, top], [x + h, y - h, top], color);
  mesh.lit([x + h, y + h, bottom], [x - h, y + h, bottom], [x - h, y + h, top], [x + h, y + h, top], color);
  mesh.lit([x - h, y + h, bottom], [x - h, y - h, bottom], [x - h, y - h, top], [x - h, y + h, top], color);
  mesh.lit([x - h, y - h, bottom], [x - h, y + h, bottom], [x + h, y + h, bottom], [x + h, y - h, bottom], color);
  mesh.cone([0.65, 0.55, floorZ], [0.65, 0.55, 0.95], 0.48, [0.66, 0.72, 0.79, 1]);
  mesh.tube([0.8, -0.8, floorZ], [0.8, -0.8, 0.25], 0.35, [0.75, 0.63, 0.46, 1], 32);
  // Close the cylinder with a flat cap.
  const center: Vec3 = [0.8, -0.8, 0.25];
  for (let side = 0; side < 32; side++) {
    const point = (i: number): Vec3 => [
      center[0] + 0.35 * Math.cos((i * Math.PI) / 16),
      center[1] + 0.35 * Math.sin((i * Math.PI) / 16),
      center[2]
    ];
    mesh.lit(center, point(side), point(side + 1), center, [0.75, 0.63, 0.46, 1]);
  }
}

/** Appends triangles to `data`: 12 floats a vertex, the position, the normal with `w` 1 when lit, and the colour. */
function createMesh(data: Float32Array) {
  const mesh = {
    count: 0,
    /** An unlit quad, wound either way. */
    flat(a: Vec3, b: Vec3, c: Vec3, e: Vec3, color: Color) {
      triangle(a, b, c, [0, 0, 1], color, 0);
      triangle(a, c, e, [0, 0, 1], color, 0);
    },
    /** A lit quad, counter-clockwise seen from outside. */
    lit(a: Vec3, b: Vec3, c: Vec3, e: Vec3, color: Color) {
      const normal = normalize(cross(subtract(b, a), subtract(c, a)));
      triangle(a, b, c, normal, color, 1);
      triangle(a, c, e, normal, color, 1);
    },
    /** A lit cylinder from `from` to `to`. */
    tube(from: Vec3, to: Vec3, radius: number, color: Color, sides: number) {
      const [u, v] = basis(subtract(to, from));
      for (let side = 0; side < sides; side++) {
        const around = (index: number) => {
          const angle = (index / sides) * Math.PI * 2;
          return add(scale(u, Math.cos(angle)), scale(v, Math.sin(angle)));
        };
        const n0 = around(side);
        const n1 = around(side + 1);
        const p = (base: Vec3, normal: Vec3) => add(base, scale(normal, radius));
        vertex(p(from, n0), n0, color, 1);
        vertex(p(from, n1), n1, color, 1);
        vertex(p(to, n1), n1, color, 1);
        vertex(p(from, n0), n0, color, 1);
        vertex(p(to, n1), n1, color, 1);
        vertex(p(to, n0), n0, color, 1);
      }
    },
    /** A lit cone with its base at `base` and its point at `tip`, closed underneath. */
    cone(base: Vec3, tip: Vec3, radius: number, color: Color) {
      const axis = normalize(subtract(tip, base));
      const [u, v] = basis(axis);
      const sides = 16;
      for (let side = 0; side < sides; side++) {
        const around = (index: number) => {
          const angle = (index / sides) * Math.PI * 2;
          return add(scale(u, Math.cos(angle)), scale(v, Math.sin(angle)));
        };
        const r0 = around(side);
        const r1 = around(side + 1);
        const slant = (radial: Vec3) =>
          normalize(add(radial, scale(axis, radius / Math.hypot(...subtract(tip, base)))));
        vertex(add(base, scale(r0, radius)), slant(r0), color, 1);
        vertex(add(base, scale(r1, radius)), slant(r1), color, 1);
        vertex(tip, slant(add(r0, r1)), color, 1);
        triangle(base, add(base, scale(r1, radius)), add(base, scale(r0, radius)), scale(axis, -1), color, 1);
      }
    }
  };
  return mesh;

  function triangle(a: Vec3, b: Vec3, c: Vec3, normal: Vec3, color: Color, lit: number) {
    vertex(a, normal, color, lit);
    vertex(b, normal, color, lit);
    vertex(c, normal, color, lit);
  }

  function vertex(position: Vec3, normal: Vec3, color: Color, lit: number) {
    if (mesh.count >= maxVertices) {
      return;
    }

    data.set([...position, 1, ...normal, lit, ...color], mesh.count * floatsPerVertex);
    mesh.count += 1;
  }
}

/** Two unit vectors perpendicular to `axis` and to each other. */
function basis(axis: Vec3): [Vec3, Vec3] {
  const direction = normalize(axis);
  const helper: Vec3 = Math.abs(direction[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = normalize(cross(direction, helper));
  return [u, cross(direction, u)];
}
