import { gpuError } from '@app-game/solid-gpu/errors';
import type { TgpuRoot } from 'typegpu';
import { brushRgb, TILE_SIZE } from '../../brush';
import { openSolverPass, type BrushSolver } from '../brushSolver';
import type { StrokeScratch } from '../tileTextures';
import { ribbonTiles, segmentBounds, validateRibbonMarks, type RibbonSegment } from './ribbonSegment';
import { transmittanceCoverage } from './transmittanceCoverage';

/** Draws pressure-tapered elliptical capsules, unioning coverage so bends and overlapping segments share opacity. */
export async function createRibbonBrushSolver(root: TgpuRoot): Promise<BrushSolver> {
  const device = root.device;
  const module = device.createShaderModule({ label: 'Calligraphic ribbon', code: ribbonShader });
  const [mask, composite] = await Promise.all([
    device.createRenderPipelineAsync({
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
    }),
    device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'fullTile' },
      fragment: { module, entryPoint: 'ink', targets: [{ format: 'rgba8unorm' }] }
    })
  ]).catch((cause: unknown) => {
    const error = gpuError('device', 'The ribbon brush pipelines could not compile.', cause);
    throw new Error(error.message, { cause: error });
  });
  let uniform: GPUBuffer | undefined;
  const slots = new WeakMap<StrokeScratch, ReturnType<typeof allocate>>();
  const staging = new Float32Array(segmentCapacity * 12);
  return {
    prepare(layer, brush) {
      uniform ??= device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const color = brushRgb(brush.color);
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
        validate: validateRibbonMarks,
        tiles: ribbonTiles,
        bounds: ribbonBounds,
        draw(tile, marks: readonly RibbonSegment[]) {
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
              const { start, end, nib } = marks[offset + i]!;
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
            const pass = tile.commands.encoder().beginRenderPass({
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
    bytes: () => uniform?.size ?? 0,
    destroy: () => uniform?.destroy()
  };

  function allocate(scratch: StrokeScratch) {
    const group = device.createBindGroup({
      layout: composite.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniform! } },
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

// Studio starts compilation at assembly. Preview renderers load the same factory on their first ribbon stroke.
createRibbonBrushSolver.background = true as const;

/** Tile-local damage of a group of swept segments, clipped to the tile edges. */
export function ribbonBounds(marks: readonly RibbonSegment[], tx: number, ty: number) {
  const ox = tx * TILE_SIZE,
    oy = ty * TILE_SIZE;
  let left = TILE_SIZE,
    top = TILE_SIZE,
    right = 0,
    bottom = 0;
  for (const mark of marks) {
    const s = segmentBounds(mark);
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

const segmentCapacity = 256;

const ribbonShader = /* wgsl */ `
struct Segment {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) a: vec4f,
  @location(1) @interpolate(flat) b: vec4f,
  @location(2) @interpolate(flat) nib: vec3f,
  @location(3) @interpolate(flat) plus: vec4f,
  @location(4) @interpolate(flat) minus: vec4f,
};

// In nib space the caps are circles. Their outer tangent normals satisfy dot(normal, line) = ra - rb.
fn tangent(a: vec4f, b: vec4f, n: vec3f, line: vec2f, sign: f32) -> vec4f {
  let len = max(length(line), 0.000001);
  let slope = clamp((a.z - b.z) / len, -1, 1);
  let normal = (line * slope + vec2f(-line.y, line.x) * sign * sqrt(1 - slope*slope)) / len;
  let offset = normal.x * n.xy + normal.y * n.z * vec2f(-n.y, n.x);
  return vec4f(a.xy + offset * a.z, b.xy + offset * b.z);
}

fn nibSpace(p: vec2f, n: vec3f) -> vec2f {
  return vec2f(dot(p,n.xy), dot(p,vec2f(-n.y,n.x)) / n.z);
}

@vertex fn segmentVertex(@builtin(vertex_index) i: u32, @location(0) a: vec4f,
                         @location(1) b: vec4f, @location(2) nib: vec4f) -> Segment {
  let corners = array<vec2f, 6>(vec2f(0,0), vec2f(1,0), vec2f(0,1), vec2f(0,1), vec2f(1,0), vec2f(1,1));
  let extent = sqrt(nib.xy * nib.xy + nib.yx * nib.yx * nib.z * nib.z);
  // Rasterize pixel centres up to half a document pixel outside the geometric bounds.
  let lo = min(a.xy - extent * a.z, b.xy - extent * b.z) - 0.5;
  let hi = max(a.xy + extent * a.z, b.xy + extent * b.z) + 0.5;
  let p = mix(lo, hi, corners[i]);
  let line = nibSpace(b.xy - a.xy, nib.xyz);
  return Segment(vec4f(p * vec2f(1,-1) / ${TILE_SIZE / 2} + vec2f(-1,1), 0, 1), a, b, nib.xyz,
    tangent(a, b, nib.xyz, line, 1), tangent(a, b, nib.xyz, line, -1));
}

// Intersect an ellipse with a vertical document-space scanline, returning the covered y interval.
fn capChord(u: f32, center: vec2f, r: f32, xx: f32, xy: f32, aspect: f32) -> vec2f {
  let h = u - center.x;
  let discriminant = xx*r*r - h*h;
  if (discriminant < 0) { return vec2f(1e20, -1e20); }
  let mid = center.y + xy/xx*h;
  let half = aspect/xx * sqrt(discriminant);
  return mid + vec2f(-half, half);
}

fn sideChord(u: f32, edge: vec4f) -> vec2f {
  if (edge.z == edge.x || u < min(edge.x, edge.z) || u > max(edge.x, edge.z)) {
    return vec2f(1e20, -1e20);
  }
  return vec2f(mix(edge.y, edge.w, (u - edge.x)/(edge.z - edge.x)));
}

@fragment fn segmentMask(in: Segment) -> @location(0) vec4f {
  // Integrate chords through the pixel square. Scan along the nib's longer screen axis so subpixel
  // thickness is integrated continuously, including at the tips of very flat ellipses.
  let flip = abs(in.nib.y) > abs(in.nib.x);
  let n = select(in.nib.xy, in.nib.yx, flip);
  let p = select(in.position.xy, in.position.yx, flip);
  let a = select(in.a.xy, in.a.yx, flip);
  let b = select(in.b.xy, in.b.yx, flip);
  let plus = select(in.plus, in.plus.yxwz, flip);
  let minus = select(in.minus, in.minus.yxwz, flip);
  let aspect = in.nib.z;
  let xx = n.x*n.x + n.y*n.y*aspect*aspect;
  let xy = n.x*n.y*(1-aspect*aspect);
  var area = 0.0;
  for (var i = 0; i < 8; i++) {
    let u = p.x - 0.5 + (f32(i) + 0.5)/8;
    let capA = capChord(u, a, in.a.z, xx, xy, aspect);
    let capB = capChord(u, b, in.b.z, xx, xy, aspect);
    let sideA = sideChord(u, plus);
    let sideB = sideChord(u, minus);
    let lo = max(p.y - 0.5, min(min(capA.x, capB.x), min(sideA.x, sideB.x)));
    let hi = min(p.y + 0.5, max(max(capA.y, capB.y), max(sideA.y, sideB.y)));
    area += max(0, hi - lo);
  }
  let line = nibSpace(in.b.xy - in.a.xy, in.nib);
  let t = clamp(dot(nibSpace(in.position.xy - in.a.xy, in.nib),line) / max(dot(line,line), 0.000001), 0, 1);
  return vec4f(1 - area/8 * mix(in.a.w, in.b.w, t));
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
