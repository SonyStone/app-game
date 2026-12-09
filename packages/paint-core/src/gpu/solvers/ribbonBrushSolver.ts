import type { TgpuRoot } from 'typegpu';
import { TILE_SIZE } from '../../brush';
import { RibbonSegment } from '../../composition/ribbonGeometry';
import { openSolverPass, type BrushMark, type BrushSolver } from '../brushSolver';
import type { StrokeScratch } from '../tileTextures';
import { transmittanceCoverage } from './transmittanceCoverage';

/** Draws pressure-tapered elliptical capsules, unioning coverage so bends and overlapping segments share opacity. */
export function createRibbonBrushSolver(root: TgpuRoot): BrushSolver {
  const device = root.device;
  const module = device.createShaderModule({ label: 'Calligraphic ribbon', code: ribbonShader });
  const mask = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module,
      entryPoint: 'segmentVertex',
      buffers: [
        {
          arrayStride: 48,
          stepMode: 'instance',
          attributes: [0, 1, 2].map((i) => ({ shaderLocation: i, offset: i * 16, format: 'float32x4' }))
        }
      ]
    },
    fragment: {
      module,
      entryPoint: 'segmentMask',
      targets: [
        {
          format: 'r16float',
          blend: {
            color: { operation: 'min', srcFactor: 'one', dstFactor: 'one' },
            alpha: { operation: 'min', srcFactor: 'one', dstFactor: 'one' }
          }
        }
      ]
    },
    primitive: { topology: 'triangle-list' }
  });
  const composite = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'fullTile' },
    fragment: { module, entryPoint: 'ink', targets: [{ format: 'rgba8unorm' }] }
  });
  const uniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const slots = new WeakMap<StrokeScratch, ReturnType<typeof allocate>>();
  const staging = new Float32Array(segmentCapacity * 12);
  return {
    prepare(layer, brush) {
      const color = [1, 3, 5].map((i) => parseInt(brush.color.slice(i, i + 2), 16) / 255);
      device.queue.writeBuffer(
        uniform,
        0,
        new Float32Array([
          ...color,
          brush.opacity,
          Number(brush.tool === 'eraser'),
          Number(!!layer.alphaLock),
          Number(brush.mixing === 'linear'),
          0
        ])
      );
      return {
        ...transmittanceCoverage(root),
        tiles: (mark) => segment(mark).tiles(),
        bounds: ribbonBounds,
        draw(tile, marks) {
          let slot = slots.get(tile.scratch);
          if (!slot) {
            slot = allocate(tile.scratch);
            slots.set(tile.scratch, slot);
            tile.scratch.resources.add(slot);
          }

          for (let offset = 0; offset < marks.length; offset += segmentCapacity) {
            if (offset) {
              tile.commands.flush();
            }

            const count = Math.min(segmentCapacity, marks.length - offset);
            for (let i = 0; i < count; i++) {
              const { start, end, nib } = segment(marks[offset + i]!);
              staging.set(
                [
                  start.x - tile.tx * TILE_SIZE,
                  start.y - tile.ty * TILE_SIZE,
                  start.radius,
                  start.flow,
                  end.x - tile.tx * TILE_SIZE,
                  end.y - tile.ty * TILE_SIZE,
                  end.radius,
                  end.flow,
                  nib.cos,
                  nib.sin,
                  nib.aspect,
                  0
                ],
                i * 12
              );
            }

            device.queue.writeBuffer(slot.instances, 0, staging, 0, count * 12);
            const pass = tile.commands
              .encoder()
              .beginRenderPass({
                colorAttachments: [{ view: tile.scratch.transmittanceRender, loadOp: 'load', storeOp: 'store' }]
              });
            pass.setPipeline(mask);
            pass.setVertexBuffer(0, slot.instances);
            pass.draw(6, count);
            pass.end();
          }

          const pass = openSolverPass(tile);
          pass.setPipeline(composite);
          pass.setBindGroup(0, slot.group);
          pass.draw(3);
          pass.end();
        }
      };
    },
    bytes: () => uniform.size,
    destroy: () => uniform.destroy()
  };

  function allocate(scratch: StrokeScratch) {
    const group = device.createBindGroup({
      layout: composite.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniform } },
        { binding: 1, resource: root.unwrap(scratch.base).createView() },
        { binding: 2, resource: root.unwrap(scratch.transmittance).createView() }
      ]
    });
    const instances = device.createBuffer({
      size: staging.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    return { group, instances, bytes: () => instances.size, destroy: () => instances.destroy() };
  }
}

/** Tile-local damage of a group of swept segments, clipped to the tile edges. */
export function ribbonBounds(marks: readonly BrushMark[], tx: number, ty: number) {
  const ox = tx * TILE_SIZE,
    oy = ty * TILE_SIZE;
  let left = TILE_SIZE,
    top = TILE_SIZE,
    right = 0,
    bottom = 0;
  for (const mark of marks) {
    const s = segment(mark);
    left = Math.min(left, s.left - ox);
    top = Math.min(top, s.top - oy);
    right = Math.max(right, s.right - ox);
    bottom = Math.max(bottom, s.bottom - oy);
  }

  const x = Math.max(0, left),
    y = Math.max(0, top);
  const width = Math.min(TILE_SIZE, right) - x,
    height = Math.min(TILE_SIZE, bottom) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

function segment(mark: BrushMark) {
  if (!(mark instanceof RibbonSegment)) {
    throw new Error('The ribbon solver requires swept nib segments.');
  }

  return mark;
}

const segmentCapacity = 256;

const ribbonShader = /* wgsl */ `
struct Segment {
  @builtin(position) position: vec4f,
  @location(0) a: vec4f,
  @location(1) b: vec4f,
  @location(2) nib: vec3f,
};

@vertex fn segmentVertex(@builtin(vertex_index) i: u32, @location(0) a: vec4f,
                         @location(1) b: vec4f, @location(2) nib: vec4f) -> Segment {
  let corners = array<vec2f, 6>(vec2f(0,0), vec2f(1,0), vec2f(0,1), vec2f(0,1), vec2f(1,0), vec2f(1,1));
  let extent = sqrt(nib.xy * nib.xy + nib.yx * nib.yx * nib.z * nib.z);
  let lo = min(a.xy - extent * a.z, b.xy - extent * b.z) - 1;
  let hi = max(a.xy + extent * a.z, b.xy + extent * b.z) + 1;
  let p = mix(lo, hi, corners[i]);
  return Segment(vec4f(p * vec2f(1,-1) / 128 + vec2f(-1,1), 0, 1), a, b, nib.xyz);
}

// In nib coordinates the elliptical footprint is circular, even on a diagonal.
fn nibSpace(p: vec2f, n: vec3f) -> vec2f {
  return vec2f(dot(p,n.xy), dot(p,vec2f(-n.y,n.x)) / n.z);
}

@fragment fn segmentMask(in: Segment) -> @location(0) vec4f {
  let p = nibSpace(in.position.xy - in.a.xy, in.nib);
  let line = nibSpace(in.b.xy - in.a.xy, in.nib);
  let t = clamp(dot(p,line) / max(dot(line,line), 0.000001), 0, 1);
  let delta = p - line * t;
  let distance = length(delta);
  let normal = delta / max(distance, 0.000001);
  let gradient = max(length(vec2f(normal.x, normal.y / in.nib.z)), 1);
  let radius = mix(in.a.z, in.b.z, t);
  let coverage = clamp(0.5 + (radius - distance) / gradient, 0, 1) * mix(in.a.w, in.b.w, t);
  return vec4f(1 - coverage);
}

struct Ink { colorOpacity: vec4f, flags: vec4f };
@group(0) @binding(0) var<uniform> brush: Ink;
@group(0) @binding(1) var base: texture_2d<f32>;
@group(0) @binding(2) var transmittance: texture_2d<f32>;

@vertex fn fullTile(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let corners = array<vec2f, 3>(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));
  return vec4f(corners[i], 0, 1);
}

fn linear(c: vec3f) -> vec3f {
  return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045));
}
fn encoded(c: vec3f) -> vec3f {
  return select(1.055 * pow(c, vec3f(1.0/2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308));
}

@fragment fn ink(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let dest = textureLoad(base, vec2i(p.xy), 0);
  let alpha = (1 - textureLoad(transmittance, vec2i(p.xy), 0).r) * brush.colorOpacity.a;
  if (brush.flags.x > 0.5) {
    return select(dest * (1-alpha), dest, brush.flags.y > 0.5);
  }
  var result = vec4f(brush.colorOpacity.rgb, 1) * alpha + dest * (1-alpha);
  if (brush.flags.z > 0.5 && result.a > 0) {
    let mixed = linear(brush.colorOpacity.rgb) * alpha + linear(dest.rgb / max(dest.a, 0.000001)) * dest.a * (1-alpha);
    result = vec4f(encoded(mixed / result.a) * result.a, result.a);
  }
  if (brush.flags.y > 0.5) {
    return vec4f(result.rgb * dest.a / max(result.a, 0.000001), dest.a);
  }
  return result;
}
`;
