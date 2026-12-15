import type { GpuContext } from '@app-game/solid-gpu/gpu/context';
import { onCleanup } from 'solid-js';
import tgpu, { d, std } from 'typegpu';
import type { GpuViewport } from '../../src/gpu/GpuView';
import { intersectPlane, rotateVector, type Quaternion, type Vec3 } from './createGizmoDrag';
import { add, createGizmoCamera, cross, normalize, scale, subtract } from './gizmoCamera';
import { axes, gizmoGeometry, type Color, type GizmoMode, type GizmoVariant } from './gizmoGeometry';

/** Scene transform, active tool and program appearance for one GPU frame. */
export type GizmoFrame = {
  position: Vec3;
  orientation: Quaternion;
  scale: Vec3;
  mode: GizmoMode;
  variant: GizmoVariant;
  active: string;
};

/** Where the floor lies: the box rests on it at the start. */
export const floorZ = -0.4;

/**
 * Draws the scene in two passes, as a 3D editor draws its manipulator: the floor grid and the lit box with depth, then
 * the gizmo over them with its own depth, so it is never hidden by the object it moves. Both passes draw with 4× MSAA
 * from one vertex list the CPU builds every frame; the vertex shader projects with the camera of `gizmoCamera`.
 */
export function createGizmoRenderer(gpu: GpuContext) {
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
  let targets: { width: number; height: number; color: GPUTexture; depth: GPUTexture } | undefined;

  onCleanup(() => {
    targets?.color.destroy();
    targets?.depth.destroy();
    vertices.buffer.destroy();
    camera.buffer.destroy();
  });

  return (frame: GizmoFrame, view: GpuViewport) => {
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

    const view3d = createGizmoCamera(view.width, view.height, frame.variant === '3ds-max' ? 45 : -58);
    const [row0, row1, row2, row3] = view3d.rows;
    camera.write({
      row0: d.vec4f(...row0),
      row1: d.vec4f(...row1),
      row2: d.vec4f(...row2),
      row3: d.vec4f(...row3),
      light: d.vec4f(...normalize([0.45, -0.7, 0.85]), 0)
    });

    const mesh = createMesh(data);
    buildScene(mesh, frame);
    const sceneCount = mesh.count;
    buildGizmo(mesh, frame, view3d);
    device.queue.writeBuffer(root.unwrap(vertices.buffer), 0, data, 0, mesh.count * floatsPerVertex);

    const encoder = device.createCommandEncoder();
    const colorView = targets.color.createView();
    const depthView = targets.depth.createView();
    const scenePass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: colorView,
          clearValue: frame.variant === 'grease-pencil' ? background : { r: 0.19, g: 0.2, b: 0.22, a: 1 },
          loadOp: 'clear',
          storeOp: 'store'
        }
      ],
      depthStencilAttachment: { view: depthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' }
    });
    pipeline.with(scenePass).draw(sceneCount);
    scenePass.end();

    const gizmoPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: colorView,
          resolveTarget: context.getCurrentTexture().createView(),
          loadOp: 'load',
          storeOp: 'discard'
        }
      ],
      depthStencilAttachment: { view: depthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' }
    });
    pipeline.with(gizmoPass).draw(mesh.count - sceneCount, 1, sceneCount);
    gizmoPass.end();
    device.queue.submit([encoder.finish()]);
  };
}

const Vertex = d.struct({ position: d.vec4f, normal: d.vec4f, color: d.vec4f });
const Camera = d.struct({ row0: d.vec4f, row1: d.vec4f, row2: d.vec4f, row3: d.vec4f, light: d.vec4f });
const floatsPerVertex = 12;
const maxVertices = 24_000;
const samples = 4;
const background = { r: 0.93, g: 0.93, b: 0.92, a: 1 };

type Mesh = ReturnType<typeof createMesh>;

/** The floor grid, the box's footprint and the box, lit, turned about Z at its position. */
function buildScene(mesh: Mesh, frame: GizmoFrame) {
  for (let line = -6; line <= 6; line += 1) {
    const at = line * 0.5;
    const color: Color =
      frame.variant === 'grease-pencil'
        ? line === 0
          ? [0.72, 0.72, 0.7, 1]
          : [0.82, 0.82, 0.8, 1]
        : line === 0
          ? [0.38, 0.39, 0.4, 1]
          : [0.26, 0.27, 0.29, 1];
    const half = line === 0 ? 0.012 : 0.008;
    mesh.flat([at - half, -3, floorZ], [at + half, -3, floorZ], [at + half, 3, floorZ], [at - half, 3, floorZ], color);
    mesh.flat([-3, at - half, floorZ], [3, at - half, floorZ], [3, at + half, floorZ], [-3, at + half, floorZ], color);
  }

  const [, , z] = frame.position;
  const corner = (u: number, v: number, w: number): Vec3 =>
    add(frame.position, rotateVector(frame.orientation, [u * frame.scale[0], v * frame.scale[1], w * frame.scale[2]]));
  const shadow = Math.max(0, 1 - (z - floorZ - 0.4) / 2);
  if (z - 0.4 > floorZ - 0.01) {
    const s = 0.44;
    const lift = floorZ + 0.002;
    const footprint = [corner(-s, -s, 0), corner(s, -s, 0), corner(s, s, 0), corner(-s, s, 0)].map(
      (point): Vec3 => [point[0], point[1], lift]
    ) as [Vec3, Vec3, Vec3, Vec3];
    mesh.flat(...footprint, [0, 0, 0, 0.16 * shadow]);
  }

  const h = 0.4;
  const faces: [Vec3, Vec3, Vec3, Vec3][] = [
    [corner(-h, -h, h), corner(h, -h, h), corner(h, h, h), corner(-h, h, h)],
    [corner(-h, -h, -h), corner(-h, h, -h), corner(h, h, -h), corner(h, -h, -h)],
    [corner(-h, -h, -h), corner(h, -h, -h), corner(h, -h, h), corner(-h, -h, h)],
    [corner(h, -h, -h), corner(h, h, -h), corner(h, h, h), corner(h, -h, h)],
    [corner(h, h, -h), corner(-h, h, -h), corner(-h, h, h), corner(h, h, h)],
    [corner(-h, h, -h), corner(-h, -h, -h), corner(-h, -h, h), corner(-h, h, h)]
  ];
  for (const face of faces) {
    mesh.lit(...face, [0.78, 0.77, 0.75, 1]);
  }

  const edges: [number, number, number][] = [];
  for (const u of [-h, h]) {
    for (const v of [-h, h]) {
      edges.push([u, v, 0]);
    }
  }
  for (const [u, v] of edges) {
    mesh.tube(corner(u, v, -h), corner(u, v, h), 0.012, [0.98, 0.55, 0.12, 1], 6);
    mesh.tube(corner(u, -h, v), corner(u, h, v), 0.012, [0.98, 0.55, 0.12, 1], 6);
    mesh.tube(corner(-h, u, v), corner(h, u, v), 0.012, [0.98, 0.55, 0.12, 1], 6);
  }
}

/** Pixel-width strips and projected tips, drawn after the scene on a fresh depth buffer. */
function buildGizmo(mesh: Mesh, frame: GizmoFrame, camera: ReturnType<typeof createGizmoCamera>) {
  const world = (point: { x: number; y: number }) =>
    intersectPlane(camera.rayAt(point), frame.position, camera.forward)!;
  const line = (a: { x: number; y: number }, b: { x: number; y: number }, width: number, color: Color) => {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1e-6) {
      return;
    }

    const x = (-(b.y - a.y) * width) / (2 * length),
      y = ((b.x - a.x) * width) / (2 * length);
    mesh.flat(
      world({ x: a.x + x, y: a.y + y }),
      world({ x: a.x - x, y: a.y - y }),
      world({ x: b.x - x, y: b.y - y }),
      world({ x: b.x + x, y: b.y + y }),
      color
    );
  };
  if (frame.variant === 'grease-pencil') {
    for (const axis of axes) {
      const a = camera.project(add(frame.position, scale(axis, -30))),
        b = camera.project(add(frame.position, scale(axis, 30)));
      line(a, b, 0.6, [0.4, 0.4, 0.4, 0.22]);
    }
  }
  for (const shape of gizmoGeometry(
    camera,
    frame.position,
    frame.mode,
    frame.variant,
    frame.active,
    frame.orientation
  )) {
    for (const polygon of shape.fills) {
      const color: Color =
        shape.part.endsWith('plane') ||
        shape.part === 'trackball' ||
        (frame.variant === '3ds-max' && shape.part === 'uniform-scale')
          ? [shape.color[0], shape.color[1], shape.color[2], frame.active === shape.part ? 0.42 : 0.16]
          : shape.color;
      for (let i = 1; i < polygon.length - 1; i++) {
        mesh.flat(world(polygon[0]!), world(polygon[i]!), world(polygon[i + 1]!), world(polygon[0]!), color);
      }
    }
    for (const [index, points] of shape.lines.entries()) {
      for (let i = 1; i < points.length; i++) {
        line(points[i - 1]!, points[i]!, shape.width, shape.lineColors?.[index] || shape.color);
      }
    }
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
