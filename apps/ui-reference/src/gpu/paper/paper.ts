import type { GpuContext } from '@app-game/solid-gpu/gpu/context';
import { onCleanup } from 'solid-js';
import tgpu, { d, std } from 'typegpu';

/** One elliptical brush deposit in paper coordinates; angle is in radians. */
export type Dab = {
  /** Centre in paper units. */
  x: number;
  /** Centre in paper units. */
  y: number;
  /** Major radius after pressure scaling, at least a quarter unit. */
  radius: number;
  /** Minor-to-major radius ratio, from 0.01 to 1. */
  roundness: number;
  /** Clockwise rotation in the paper's downward Y coordinates. */
  angle: number;
  /** Encoded RGB channels, each from zero to one. */
  color: readonly [number, number, number];
  /** Deposited flow alpha, from zero to one; accumulated per dab. */
  opacity: number;
};
/** Ordered deposits on opaque warm paper, scaled to fill the canvas. */
export type PaperScene = {
  /** Paper coordinate width; must be positive. */
  width: number;
  /** Paper coordinate height; must be positive. */
  height: number;
  /** Source-over paint order; at most 8192 deposits per scene. */
  dabs: readonly Dab[];
};
/** Input pressure controls both diameter and deposited flow. */
export type InkPoint = {
  /** Position in paper units. */
  x: number;
  /** Position in paper units. */
  y: number;
  /** Normalized pressure, defaults to one; diameter has a 4% floor. */
  pressure?: number;
};

/**
 * Small computed-tip renderer following paint-core's diameter-relative spacing and abr-paint's rotated stamp quads.
 * Uses a hard round computed tip, premultiplied source-over flow and pressure-scaled size; no ABR texture effects.
 * Resources belong to the GpuView owner and frames draw only when its scene changes.
 */
export function createPaperRenderer({ root, device, context, format }: GpuContext) {
  const viewport = root.createUniform(d.vec2f);
  const deposits = root.createReadonly(d.arrayOf(Stamp, capacity));
  onCleanup(() => {
    viewport.buffer.destroy();
    deposits.buffer.destroy();
  });
  const vertex = tgpu.vertexFn({
    in: { index: d.builtin.vertexIndex, instance: d.builtin.instanceIndex },
    out: { position: d.builtin.position, uv: d.vec2f, color: d.vec4f }
  })((input) => {
    'use gpu';
    const corners = d.arrayOf(
      d.vec2f,
      6
    )([d.vec2f(-1, -1), d.vec2f(1, -1), d.vec2f(-1, 1), d.vec2f(-1, 1), d.vec2f(1, -1), d.vec2f(1, 1)]);
    const stamp = deposits.$[input.instance]!;
    const uv = corners[input.index]!;
    const local = std.mul(uv, stamp.shape.xy);
    const c = std.cos(stamp.shape.z);
    const s = std.sin(stamp.shape.z);
    const point = std.add(stamp.center.xy, d.vec2f(local.x * c - local.y * s, local.x * s + local.y * c));
    return {
      position: d.vec4f((point.x / viewport.$.x) * 2 - 1, 1 - (point.y / viewport.$.y) * 2, 0, 1),
      uv,
      color: stamp.color
    };
  });
  const fragment = tgpu.fragmentFn({ in: { uv: d.vec2f, color: d.vec4f }, out: d.vec4f })((input) => {
    'use gpu';
    const coverage = 1 - std.smoothstep(0.9, 1, std.length(input.uv));
    const alpha = coverage * input.color.w;
    return d.vec4f(std.mul(input.color.xyz, alpha), alpha);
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
  return (scene: PaperScene) => {
    if (scene.dabs.length > capacity) {
      throw new Error('Paper scene exceeds deposit capacity');
    }
    viewport.write(d.vec2f(scene.width, scene.height));
    const data = scene.dabs.map((dab) => ({
      center: d.vec4f(dab.x, dab.y, 0, 0),
      shape: d.vec4f(dab.radius, dab.radius * dab.roundness, dab.angle, 0),
      color: d.vec4f(...dab.color, dab.opacity)
    }));
    if (data.length) {
      deposits.writePartial(data.map((value, idx) => ({ idx, value })));
    }
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: context.getCurrentTexture().createView(),
          clearValue: { r: paper[0], g: paper[1], b: paper[2], a: 1 },
          loadOp: 'clear',
          storeOp: 'store'
        }
      ]
    });
    if (data.length) {
      pipeline.with(pass).draw(6, data.length);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
  };
}

/** Resamples a polyline at 12% of the pressure-scaled diameter, carrying spacing across segments. */
export function dabStroke(
  points: readonly InkPoint[],
  size = 24,
  color: Dab['color'] = [0.18, 0.32, 0.4],
  opacity = 0.3,
  angle = 0,
  roundness = 1
): Dab[] {
  const dabs: Dab[] = [];
  const deposit = (point: InkPoint) => {
    const pressure = Math.max(0.04, Math.min(1, point.pressure ?? 1));
    dabs.push({
      x: point.x,
      y: point.y,
      radius: Math.max(0.25, size * 0.5 * pressure),
      color,
      opacity: opacity * pressure,
      angle,
      roundness: Math.max(0.01, roundness)
    });
    return Math.max(0.05, size * pressure * 0.12);
  };
  if (!points.length) {
    return dabs;
  }
  let remaining = deposit(points[0]!);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    let distance = remaining;
    while (distance <= length + 1e-9) {
      const t = Math.min(1, distance / length);
      distance += deposit({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        pressure: (a.pressure ?? 1) + ((b.pressure ?? 1) - (a.pressure ?? 1)) * t
      });
    }
    remaining = distance - length;
  }
  return dabs;
}

/** Same elliptical coverage and source-over flow as the GPU, without pixel readback. */
export function samplePaper(scene: PaperScene, x: number, y: number): string {
  const rgb: number[] = [...paper];
  for (const dab of scene.dabs) {
    const dx = x - dab.x;
    const dy = y - dab.y;
    const c = Math.cos(dab.angle);
    const s = Math.sin(dab.angle);
    const radius = Math.hypot((dx * c + dy * s) / dab.radius, (-dx * s + dy * c) / (dab.radius * dab.roundness));
    const t = Math.max(0, Math.min(1, (radius - 0.9) / 0.1));
    const alpha = (1 - t * t * (3 - 2 * t)) * dab.opacity;
    for (let i = 0; i < 3; i++) {
      rgb[i] = rgb[i]! * (1 - alpha) + dab.color[i]! * alpha;
    }
  }
  return `#${rgb
    .map((value) =>
      Math.round(value * 255)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`;
}

/** A blue, terracotta and ochre study, shared by the painting and its eyedropper. */
export function paintedScene(): PaperScene {
  return {
    width: 300,
    height: 240,
    dabs: [
      ...dabStroke(
        Array.from({ length: 60 }, (_, i) => ({
          x: 35 + i * 3.2,
          y: 150 + Math.sin(i / 12) * 35,
          pressure: 0.55 + Math.sin(i / 22) * 0.4
        })),
        64,
        [0.78, 0.32, 0.23],
        0.36
      ),
      ...dabStroke(
        Array.from({ length: 70 }, (_, i) => ({
          x: 70 + i * 2.5,
          y: 100 + Math.sin(i / 16) * 48,
          pressure: 0.6 + Math.sin(i / 25) * 0.35
        })),
        48,
        [0.18, 0.45, 0.57],
        0.4
      ),
      ...dabStroke(
        [
          { x: 175, y: 47 },
          { x: 240, y: 61 }
        ],
        36,
        [0.85, 0.65, 0.22],
        0.5
      )
    ]
  };
}

const paper = [0.98, 0.965, 0.93] as const;
const capacity = 8192;
const Stamp = d.struct({ center: d.vec4f, shape: d.vec4f, color: d.vec4f });
