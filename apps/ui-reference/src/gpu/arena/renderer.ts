import type { GpuContext } from '@app-game/solid-gpu/gpu/context';
import tgpu, { d, std } from 'typegpu';

/** A rounded rectangle or disc in the same world coordinates as the DOM overlay. */
export type SceneShape = {
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  radius?: number;
  color: readonly [number, number, number];
  /** False for ground grid lines and shadows. Defaults to true. */
  outlined?: boolean;
  /** Edge feather in world units. Defaults to antialiasing only. */
  softness?: number;
  /** Shape opacity. Defaults to one. */
  opacity?: number;
};

/** A top-left camera and its visible world extent, with back-to-front shapes. */
export type SceneFrame = { x?: number; y?: number; width: number; height: number; shapes: readonly SceneShape[] };

/**
 * Instanced SDF tokens and obstacles over a light ground grid, with subtle shading and soft shadows.
 * The caller supplies world extents matching its SVG viewBox or DOM projection. Draws only when GpuView changes.
 */
export function createTokenSceneRenderer({ root, device, context, format }: GpuContext) {
  const camera = root.createUniform(d.vec4f);
  const bodies = root.createReadonly(d.arrayOf(Body, capacity));
  const varying = {
    softness: d.interpolate('flat', d.f32),
    local: d.vec2f,
    shape: d.interpolate('flat', d.vec4f),
    color: d.interpolate('flat', d.vec4f)
  };
  const vertex = tgpu.vertexFn({
    in: { vertex: d.builtin.vertexIndex, instance: d.builtin.instanceIndex },
    out: { position: d.builtin.position, ...varying }
  })(({ vertex, instance }) => {
    'use gpu';
    const item = bodies.$[instance]!;
    const corner = d.vec2f(
      std.select(-1, 1, vertex === 1 || vertex === 2 || vertex === 4),
      std.select(-1, 1, vertex === 2 || vertex === 4 || vertex === 5)
    );
    const local = std.mul(corner, std.add(item.shape.xy, std.max(1, item.place.w * 2)));
    const c = std.cos(item.place.z);
    const s = std.sin(item.place.z);
    const world = std.add(item.place.xy, d.vec2f(local.x * c - local.y * s, local.x * s + local.y * c));
    const uv = std.div(std.sub(world, camera.$.xy), camera.$.zw);
    return {
      position: d.vec4f(uv.x * 2 - 1, 1 - uv.y * 2, 0, 1),
      local,
      softness: item.place.w,
      shape: item.shape,
      color: item.color
    };
  });
  const fragment = tgpu.fragmentFn({ in: varying, out: d.vec4f })((input) => {
    'use gpu';
    const q = std.sub(std.abs(input.local), std.sub(input.shape.xy, input.shape.z));
    const distance = std.length(std.max(q, d.vec2f(0))) + std.min(std.max(q.x, q.y), 0) - input.shape.z;
    const aa = std.max(std.fwidth(distance), std.max(input.softness, 0.05));
    const alpha = (1 - std.smoothstep(-aa, aa, distance)) * input.color.w;
    const edge = std.smoothstep(-input.shape.w - aa, -input.shape.w + aa, distance);
    const light = std.clamp(
      1 - (input.local.x / input.shape.x) * 0.025 - (input.local.y / input.shape.y) * 0.035,
      0.72,
      1.16
    );
    const fill = std.mul(input.color.xyz, light);
    const ink = std.mix(fill, d.vec3f(0.36, 0.4, 0.44), edge);
    return d.vec4f(std.mul(ink, alpha), alpha);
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
    }
  });
  return (frame: SceneFrame) => {
    const shapes = [...groundGrid(frame), ...frame.shapes];
    if (shapes.length > capacity) {
      throw new Error('Token scene shape capacity exceeded');
    }
    camera.write(d.vec4f(frame.x ?? 0, frame.y ?? 0, frame.width, frame.height));
    bodies.write([
      ...shapes.map((shape) => ({
        place: d.vec4f(shape.x, shape.y, shape.angle ?? 0, shape.softness ?? 0),
        shape: d.vec4f(shape.width / 2, shape.height / 2, shape.radius ?? 0.7, shape.outlined === false ? -10 : 0.5),
        color: d.vec4f(...shape.color, shape.opacity ?? 1)
      })),
      ...Array.from({ length: capacity - shapes.length }, () => ({
        place: d.vec4f(),
        shape: d.vec4f(),
        color: d.vec4f()
      }))
    ]);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: context.getCurrentTexture().createView(),
          clearValue: [0.947, 0.953, 0.96, 1],
          loadOp: 'clear',
          storeOp: 'store'
        }
      ]
    });
    pipeline.with(pass).draw(6, shapes.length);
    pass.end();
    device.queue.submit([encoder.finish()]);
  };
}

/** A plain obstacle with a quiet, lower-right soft shadow. */
export function sceneObstacle(x: number, y: number, width: number, height: number): SceneShape[] {
  return [
    {
      x: x + 0.7,
      y: y + 1,
      width,
      height,
      radius: 1,
      color: [0.3, 0.35, 0.4],
      outlined: false,
      opacity: 0.12,
      softness: 1.4
    },
    { x, y, width, height, radius: 0.7, color: [0.78, 0.81, 0.84] }
  ];
}

/** A map token with a white heading notch; angle zero points right. Size is its diameter. */
export function sceneToken(x: number, y: number, size: number, angle = 0, secondary = false): SceneShape[] {
  const color: SceneShape['color'] = secondary ? [0.72, 0.47, 0.31] : [0.25, 0.49, 0.68];
  return [
    {
      x: x + size * 0.04,
      y: y + size * 0.08,
      width: size,
      height: size,
      radius: size / 2,
      color: [0.3, 0.35, 0.4],
      outlined: false,
      opacity: 0.15,
      softness: size * 0.1
    },
    { x, y, width: size, height: size, radius: size / 2, color },
    {
      x: x + Math.cos(angle) * size * 0.3,
      y: y + Math.sin(angle) * size * 0.3,
      width: size * 0.27,
      height: size * 0.12,
      angle,
      radius: size * 0.025,
      color: [0.97, 0.98, 0.99],
      outlined: false
    }
  ];
}

/** Grid lines share the camera's world coordinates, so they stay attached during panning. */
function groundGrid(frame: SceneFrame): SceneShape[] {
  const spacing = frame.width / 10;
  const x = frame.x ?? 0;
  const y = frame.y ?? 0;
  const lines: SceneShape[] = [];
  for (let at = Math.ceil(x / spacing) * spacing; at < x + frame.width; at += spacing) {
    lines.push({
      x: at,
      y: y + frame.height / 2,
      width: spacing * 0.012,
      height: frame.height,
      radius: 0,
      color: [0.87, 0.89, 0.91],
      outlined: false
    });
  }
  for (let at = Math.ceil(y / spacing) * spacing; at < y + frame.height; at += spacing) {
    lines.push({
      x: x + frame.width / 2,
      y: at,
      width: frame.width,
      height: spacing * 0.012,
      radius: 0,
      color: [0.87, 0.89, 0.91],
      outlined: false
    });
  }
  return lines;
}

const Body = d.struct({ place: d.vec4f, shape: d.vec4f, color: d.vec4f });
const capacity = 128;
