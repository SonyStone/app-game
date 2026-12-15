import { maskParams } from '@app-game/abr-brush/maskAccumulationGpu';
import {
  blendModeId,
  brushNoise,
  dualCoverage,
  fingerPaintCompositeInSpace,
  grain,
  linearSourceOver,
  lockAlpha,
  mixerComposite,
  retouchCompositeInSpace,
  sampleMixing,
  textureCoverage,
  spacingCoverage,
  textureTone,
  wetEdgesCoverage
} from '@app-game/abr-brush/effects';
import { paintBlend, paintModes } from '@app-game/abr-brush/paintBlend';
import { pencilCoverage } from '@app-game/abr-brush/pencil';
import { affineSecondaryBlend } from '@app-game/abr-brush/secondaryMask';
import { sampleTipPlanByte } from '@app-game/abr-brush/tipRasterGpu';
import { common, d, std, tgpu, type TgpuRoot } from 'typegpu';

/** Creates every render pipeline and the shared sampler used by ABR stamping on one device. */
export function createAbrPipelines(root: TgpuRoot) {
  return {
    sampler: root.createSampler({ minFilter: 'linear', magFilter: 'linear', mipmapFilter: 'linear' }),
    /** Paint plus max-blended coverage mask targets for ordinary stamp accumulation. */
    primary: root.createRenderPipeline({
      attribs: abrStampLayout.attrib,
      vertex,
      fragment,
      targets: {
        paint: {
          format: 'rgba8unorm',
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
          }
        },
        mask: {
          format: 'rgba8unorm',
          blend: {
            color: { operation: 'max', srcFactor: 'one', dstFactor: 'one' },
            alpha: { operation: 'max', srcFactor: 'one', dstFactor: 'one' }
          }
        }
      }
    }),
    /** The same targets for approximate coarse masks, drawn with each stamp's traced tip quad. */
    tracedPrimary: root.createRenderPipeline({
      attribs: {
        placement: tracedQuadLayout.attrib.placement,
        axis: tracedQuadLayout.attrib.axis,
        corners: tracedQuadLayout.attrib.corners,
        dynamics: abrStampLayout.attrib.dynamics,
        color: abrStampLayout.attrib.color
      },
      vertex: tracedVertex,
      fragment: tracedFragment,
      targets: {
        paint: {
          format: 'rgba8unorm',
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }
          }
        },
        mask: {
          format: 'rgba8unorm',
          blend: {
            color: { operation: 'max', srcFactor: 'one', dstFactor: 'one' },
            alpha: { operation: 'max', srcFactor: 'one', dstFactor: 'one' }
          }
        }
      }
    }),
    /** Renders one stamp's coverage into the mask rasterizer's source view. */
    maskSource: root.createRenderPipeline({
      vertex: maskSourceVertex,
      fragment: maskSourceFragment,
      targets: { format: 'rgba8unorm' }
    }),
    /** Current secondary tips are affine; PSD/ABR accumulates their byte coverage. */
    secondary: root.createRenderPipeline({
      attribs: abrStampLayout.attrib,
      vertex,
      fragment: secondaryFragment,
      targets: { format: 'rgba8unorm', blend: affineSecondaryBlend }
    }),
    composite: root.createRenderPipeline({
      vertex: common.fullScreenTriangle,
      fragment: compositeFragment,
      targets: { format: 'rgba8unorm' }
    }),
    /** Composites one stamp straight into a caller-owned destination pass. */
    direct: root.createRenderPipeline({
      attribs: abrStampLayout.attrib,
      vertex,
      fragment: directFragment,
      targets: { format: 'rgba8unorm' }
    }),
    /** Direct variant whose vertex placement comes from the pickup uniform for shared-area deposits. */
    sharedDirect: root.with(sharedStamp, true).createRenderPipeline({
      attribs: abrStampLayout.attrib,
      vertex,
      fragment: directFragment,
      targets: { format: 'rgba8unorm' }
    }),
    sampledTip: root.createRenderPipeline({
      attribs: { dynamics: abrStampLayout.attrib.dynamics, color: abrStampLayout.attrib.color },
      vertex: sampledTipVertex,
      fragment: sampledTipFragment,
      targets: { format: 'rgba8unorm' }
    }),
    /** Secondary tips read from complete row plans shared by every tile of a paint call. */
    sampledSecondary: root.createRenderPipeline({
      attribs: planRowLayout.attrib,
      vertex: sampledSecondaryVertex,
      fragment: sampledSecondaryFragment,
      targets: { format: 'rgba8unorm', blend: affineSecondaryBlend }
    })
  };
}

/** Per-tile stamp uniforms. Vector lanes are addressed through the named lane constants below. */
export const Params = d.struct({
  /** xy: world origin of the tile modulo 65536; z: alpha lock; w: linear color mixing. See originLane. */
  origin: d.vec4f,
  /** Pattern width, height, scale and texture blend mode. See textureLane. */
  texture: d.vec4f,
  /** Pattern invert, brightness, contrast and pencil coverage. See toneLane. */
  tone: d.vec4f,
  /** Feature toggles. See flagsLane. */
  flags: d.vec4f,
  /** Texture depth, dual mode, wet edges and paint blend mode. See extraLane. */
  extra: d.vec4f,
  /** Global tool opacity applied after all mask operations. */
  compositeOpacity: d.f32,
  tipLodBias: d.f32,
  /** Document pixels covered by one adaptive mask pixel; detailed paths use one. */
  rasterScale: d.f32,
  /** One of maskAccumulation. Fixed and straight color modes already contain accumulated alpha. */
  maskAccumulation: d.u32,
  maskColor: d.vec4f
});

/** Float offsets derived from the shader schema, including struct alignment and padding. */
export const paramsOffsets = {
  origin: d.memoryLayoutOf(Params, (value) => value.origin).offset / 4,
  texture: d.memoryLayoutOf(Params, (value) => value.texture).offset / 4,
  tone: d.memoryLayoutOf(Params, (value) => value.tone).offset / 4,
  flags: d.memoryLayoutOf(Params, (value) => value.flags).offset / 4,
  extra: d.memoryLayoutOf(Params, (value) => value.extra).offset / 4,
  tipLodBias: d.memoryLayoutOf(Params, (value) => value.tipLodBias).offset / 4,
  rasterScale: d.memoryLayoutOf(Params, (value) => value.rasterScale).offset / 4,
  compositeOpacity: d.memoryLayoutOf(Params, (value) => value.compositeOpacity).offset / 4,
  maskAccumulation: d.memoryLayoutOf(Params, (value) => value.maskAccumulation).offset / 4,
  maskColor: d.memoryLayoutOf(Params, (value) => value.maskColor).offset / 4
};

/** Lanes of Params.origin. */
export const originLane = { x: 0, y: 1, alphaLock: 2, linearMixing: 3 } as const;

/** Lanes of Params.texture. */
export const textureLane = { width: 0, height: 1, scale: 2, mode: 3 } as const;

/** Lanes of Params.tone. */
export const toneLane = { invert: 0, brightness: 1, contrast: 2, pencil: 3 } as const;

/** Lanes of Params.flags; each is 1 when enabled. */
export const flagsLane = { texture: 0, textureEachTip: 1, dual: 2, noise: 3 } as const;

/** Lanes of Params.extra. blendMode holds an index into paintModes. */
export const extraLane = { depth: 0, dualMode: 1, wetEdges: 2, blendMode: 3 } as const;

/** Values of Params.maskAccumulation. The first three match paintbrushMaskMode. */
export const maskAccumulation = { stamp: 0, fixedColor: 1, straightColor: 2, approximate: 3 } as const;

/** Paint blend mode indices with dedicated compositing branches. */
const dissolveMode = paintModes.indexOf('Dslv');
const behindMode = paintModes.indexOf('Bhnd');
const clearMode = paintModes.indexOf('Cler');

/** Dual-brush mode whose coverage keeps the unclamped per-stamp opacity. */
const dualHardMixMode = blendModeId('hardMix');

/** One ABR stamp: 16 floats, matching the sampler's stamp stride. */
export const Stamp = d.struct({ bounds: d.vec4f, transform: d.vec4f, dynamics: d.vec4f, color: d.vec4f });

/** Instance-rate vertex layout for ABR stamps. */
export const abrStampLayout = tgpu.vertexLayout(d.arrayOf(Stamp), 'instance');

/** Read-only storage binding for ABR stamps, used by batched computed-tip coverage and unbatched maskSource. */
export const stampStorageLayout = tgpu.bindGroupLayout({
  stamps: { storage: d.arrayOf(Stamp), access: 'readonly' }
});

/**
 * A stamp's traced tip parallelogram in tile pixels: `placement` is its center (xy) and the half edge along the
 * tip's u axis (zw); `axis` is the half edge along v (xy) and the tip texture coordinate at the first corner (zw);
 * `corners` is the texture coordinate at the opposite corner (xy).
 */
export const TracedQuad = d.struct({ placement: d.vec4f, axis: d.vec4f, corners: d.vec4f });

/** Instance-rate vertex layout for traced tip quads, parallel to abrStampLayout. */
export const tracedQuadLayout = tgpu.vertexLayout(d.arrayOf(TracedQuad), 'instance');

/**
 * Location and tile-clipped bounds of a sampled secondary stamp's complete row plan: `plan.x` is its first uploaded
 * row, `plan.yz` the tile origin relative to the plan's origin in document pixels, `plan.w` the adaptive spacing
 * ratio in 1/1024 units, and `rect` the clipped tile bounds `[left, top, right, bottom]`.
 */
export const PlanRow = d.struct({ plan: d.vec4i, rect: d.vec4i });

/** Instance-rate vertex layout for instanced secondary row plans. */
export const planRowLayout = tgpu.vertexLayout(d.arrayOf(PlanRow), 'instance');

/** Tip, pattern and uniforms shared by stamp shaders. */
export const stampLayout = tgpu.bindGroupLayout({
  params: { uniform: Params },
  tip: { texture: d.texture2d() },
  pattern: { texture: d.texture2d() },
  sampler: { sampler: 'filtering' }
});

/** Canvas pickup placement uniforms for composites. Vector lanes are addressed through pickupFlagsLane. */
export const PickupParams = d.struct({
  placement: d.vec4f,
  /** Pickup active, strength, finger painting and mode. See pickupFlagsLane. */
  flags: d.vec4f,
  clip: d.vec4f,
  sampleSize: d.vec2f,
  center: d.vec2f
});

/** Float offsets derived from the shader schema, including struct alignment and padding. */
export const pickupOffsets = {
  placement: d.memoryLayoutOf(PickupParams, (value) => value.placement).offset / 4,
  flags: d.memoryLayoutOf(PickupParams, (value) => value.flags).offset / 4,
  clip: d.memoryLayoutOf(PickupParams, (value) => value.clip).offset / 4,
  sampleSize: d.memoryLayoutOf(PickupParams, (value) => value.sampleSize).offset / 4,
  center: d.memoryLayoutOf(PickupParams, (value) => value.center).offset / 4
};

/** Lanes of PickupParams.flags. mode holds one of pickupMode. */
export const pickupFlagsLane = { active: 0, strength: 1, fingerPainting: 2, mode: 3 } as const;

/** Values of the PickupParams.flags mode lane. */
export const pickupMode = { retouch: 0, mixer: 1, history: 2 } as const;

/** Tile scratch, pickup patch and uniforms read by the composite and direct paths. */
export const compositeLayout = tgpu.bindGroupLayout({
  pickup: { texture: d.texture2d() },
  pickupSampler: { sampler: 'filtering' },
  pickupParams: { uniform: PickupParams },
  base: { texture: d.texture2d() },
  mask: { texture: d.texture2d() },
  paint: { texture: d.texture2d() },
  dual: { texture: d.texture2d() },
  pattern: { texture: d.texture2d() },
  params: { uniform: Params }
});

/** Samples the same byte plan/effects as the fragment path, without a temporary render target. */
export function sampledMaskByte(x: number, row: number): number {
  'use gpu';
  const p = maskParams.$();
  const at = p.destinationOffset + row * p.destinationStride + x;
  const px = at % 256;
  const py = d.u32(at / 256);
  const byte = sampleTipPlanByte(d.u32(d.i32(px) + p.planX), p.planRow + row);
  const position = d.vec4f(d.f32(px) + 0.5, d.f32(py) + 0.5, 0, 1);
  const coverage = spacingCoverage(
    stampEffects(d.f32(std.max(byte, 0)) / 255, position, p.sourceData), p.sourceData.x, p.color.w
  );
  return d.u32(std.round(std.clamp(coverage, 0, 1) * 255));
}

/** Samples a computed tip and stamp effects directly into batched mask scratch without per-dab render passes. */
export function computedMaskByte(x: number, row: number): number {
  'use gpu';
  const p = maskParams.$();
  const at = p.destinationOffset + row * p.destinationStride + x;
  const px = d.f32(at % 256) + 0.5;
  const py = d.f32(d.u32(at / 256)) + 0.5;
  const stamp = stampStorageLayout.$.stamps[d.u32(p.planX)]!;
  const coverage = computedTipCoverage(px, py, stamp.bounds, stamp.transform, p.sourceData, p.color.w);
  return d.u32(std.round(std.clamp(coverage, 0, 1) * 255));
}

/** Evaluates a computed tip's rotated quad, isotropic mip LOD and stamp effects at pixel center `(px, py)`. */
function computedTipCoverage(
  px: number,
  py: number,
  bounds: d.v4f,
  transform: d.v4f,
  dynamics: d.v4f,
  spacing: number
): number {
  'use gpu';
  const dx = px - bounds.x;
  const dy = py - bounds.y;
  const localX = dx * transform.x + dy * transform.y;
  const localY = -dx * transform.y + dy * transform.x;
  const halfX = std.max(0.00001, bounds.z);
  const halfY = std.max(0.00001, bounds.w);
  const cornerX = localX / halfX;
  const cornerY = localY / halfY;
  const inside = std.abs(cornerX) <= 1 && std.abs(cornerY) <= 1;
  const tipUv = d.vec2f(cornerX * transform.z * 0.5 + 0.5, cornerY * transform.w * 0.5 + 0.5);
  const texSize = d.vec2f(std.textureDimensions(stampLayout.$.tip));
  const scaleX = texSize.x / (2 * halfX);
  const scaleY = texSize.y / (2 * halfY);
  const ddxSq = scaleX * scaleX * transform.x * transform.x + scaleY * scaleY * transform.y * transform.y;
  const ddySq = scaleX * scaleX * transform.y * transform.y + scaleY * scaleY * transform.x * transform.x;
  const lod = std.max(0, 0.5 * std.log2(std.max(0.000001, std.max(ddxSq, ddySq))));
  const sample = std.textureSampleLevel(stampLayout.$.tip, stampLayout.$.sampler, tipUv, lod).r;
  const position = d.vec4f(px, py, 0, 1);
  const tipped = std.select(0, stampEffects(sample, position, dynamics), inside);
  return spacingCoverage(tipped, dynamics.x, spacing);
}

const sharedStamp = tgpu.slot(false);

const vertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, bounds: d.vec4f, transform: d.vec4f, dynamics: d.vec4f, color: d.vec4f },
  out: { position: d.builtin.position, uv: d.vec2f, dynamics: d.vec4f, color: d.vec4f }
})((input) => {
  'use gpu';
  const corners = d.arrayOf(
    d.vec2f,
    6
  )([d.vec2f(-1, -1), d.vec2f(1, -1), d.vec2f(-1, 1), d.vec2f(-1, 1), d.vec2f(1, -1), d.vec2f(1, 1)]);
  const corner = corners[input.index]!;
  const local = std.mul(corner, input.bounds.zw);
  let center = d.vec2f(input.bounds.xy);
  let halfTarget = d.vec2f(128);
  if (sharedStamp.$) {
    // CPU subtraction preserves local precision at large document coordinates.
    center = d.vec2f(compositeLayout.$.pickupParams.center);
    halfTarget = std.mul(d.vec2f(std.textureDimensions(compositeLayout.$.base)), 0.5);
  }
  const pixel = std.add(
    center,
    d.vec2f(
      local.x * input.transform.x - local.y * input.transform.y,
      local.x * input.transform.y + local.y * input.transform.x
    )
  );
  return {
    position: d.vec4f(pixel.x / halfTarget.x - 1, 1 - pixel.y / halfTarget.y, 0, 1),
    uv: std.add(std.mul(std.mul(corner, input.transform.zw), 0.5), d.vec2f(0.5)),
    dynamics: d.vec4f(input.dynamics),
    color: d.vec4f(input.color)
  };
});

const fragment = tgpu.fragmentFn({
  in: { position: d.builtin.position, uv: d.vec2f, dynamics: d.vec4f, color: d.vec4f },
  out: { paint: d.vec4f, mask: d.vec4f }
})((input) => {
  'use gpu';
  const position = d.vec4f(std.mul(input.position.xy, stampLayout.$.params.rasterScale), input.position.zw);
  const coverage = shadeStamp(position, input.uv, input.dynamics, input.color);
  return { paint: coverage.paint, mask: coverage.mask };
});

const tracedVertex = tgpu.vertexFn({
  in: {
    index: d.builtin.vertexIndex,
    placement: d.vec4f,
    axis: d.vec4f,
    corners: d.vec4f,
    dynamics: d.vec4f,
    color: d.vec4f
  },
  out: { position: d.builtin.position, uv: d.vec2f, dynamics: d.vec4f, color: d.vec4f }
})((input) => {
  'use gpu';
  const corners = d.arrayOf(
    d.vec2f,
    6
  )([d.vec2f(-1, -1), d.vec2f(1, -1), d.vec2f(-1, 1), d.vec2f(-1, 1), d.vec2f(1, -1), d.vec2f(1, 1)]);
  const corner = corners[input.index]!;
  const pixel = std.add(
    input.placement.xy,
    std.add(std.mul(input.placement.zw, corner.x), std.mul(input.axis.xy, corner.y))
  );
  const along = std.add(std.mul(corner, 0.5), d.vec2f(0.5));
  return {
    position: d.vec4f(pixel.x / 128 - 1, 1 - pixel.y / 128, 0, 1),
    uv: std.mix(input.axis.zw, input.corners.xy, along),
    dynamics: d.vec4f(input.dynamics),
    color: d.vec4f(input.color)
  };
});

/** The traced quad carries the format's one-pixel margin around the tip; outside the tip it deposits nothing. */
const tracedFragment = tgpu.fragmentFn({
  in: { position: d.builtin.position, uv: d.vec2f, dynamics: d.vec4f, color: d.vec4f },
  out: { paint: d.vec4f, mask: d.vec4f }
})((input) => {
  'use gpu';
  const position = d.vec4f(std.mul(input.position.xy, stampLayout.$.params.rasterScale), input.position.zw);
  const coverage = shadeStamp(position, input.uv, input.dynamics, input.color);
  const inside = input.uv.x >= 0 && input.uv.y >= 0 && input.uv.x <= 1 && input.uv.y <= 1;
  return {
    paint: std.select(d.vec4f(0), coverage.paint, inside),
    mask: std.select(d.vec4f(0), coverage.mask, inside)
  };
});

const maskSourceVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, instance: d.builtin.instanceIndex },
  out: { position: d.builtin.position, instance: d.interpolate('flat', d.u32) }
})((input) => {
  'use gpu';
  const x = d.f32((input.index << 1) & 2);
  const y = d.f32(input.index & 2);
  return { position: d.vec4f(x * 2 - 1, 1 - y * 2, 0, 1), instance: input.instance };
});

const maskSourceFragment = tgpu.fragmentFn({
  in: { position: d.builtin.position, instance: d.interpolate('flat', d.u32) },
  out: d.vec4f
})((input) => {
  'use gpu';
  const stamp = stampStorageLayout.$.stamps[input.instance]!;
  const coverage = computedTipCoverage(
    input.position.x,
    input.position.y,
    stamp.bounds,
    stamp.transform,
    stamp.dynamics,
    stamp.color.w
  );
  const quantized = d.f32(d.u32(std.round(std.clamp(coverage, 0, 1) * 255))) / 255;
  return d.vec4f(quantized);
});

const sampledTipVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, instance: d.builtin.instanceIndex, dynamics: d.vec4f, color: d.vec4f },
  out: {
    position: d.builtin.position,
    firstRow: d.interpolate('flat', d.u32),
    dynamics: d.vec4f,
    spacing: d.interpolate('flat', d.f32)
  }
})((input) => {
  'use gpu';
  const x = d.f32((input.index << 1) & 2);
  const y = d.f32(input.index & 2);
  return {
    position: d.vec4f(x * 2 - 1, 1 - y * 2, 0, 1),
    firstRow: input.instance * 256,
    dynamics: input.dynamics,
    spacing: input.color.w
  };
});

const sampledTipFragment = tgpu.fragmentFn({
  in: {
    position: d.builtin.position,
    firstRow: d.interpolate('flat', d.u32),
    dynamics: d.vec4f,
    spacing: d.interpolate('flat', d.f32)
  },
  out: d.vec4f
})((input) => {
  'use gpu';
  const byte = sampleTipPlanByte(d.u32(input.position.x), input.firstRow + d.u32(input.position.y));
  const coverage = stampEffects(d.f32(std.max(byte, 0)) / 255, input.position, input.dynamics);
  return d.vec4f(spacingCoverage(coverage, input.dynamics.x, input.spacing));
});

const sampledSecondaryVertex = tgpu.vertexFn({
  in: { index: d.builtin.vertexIndex, plan: d.vec4i, rect: d.vec4i },
  out: { position: d.builtin.position, plan: d.interpolate('flat', d.vec4i) }
})((input) => {
  'use gpu';
  const corners = d.arrayOf(
    d.vec2i,
    6
  )([d.vec2i(0, 0), d.vec2i(1, 0), d.vec2i(0, 1), d.vec2i(0, 1), d.vec2i(1, 0), d.vec2i(1, 1)]);
  const corner = corners[input.index]!;
  const px = d.f32(std.select(input.rect.x, input.rect.z, corner.x > 0));
  const py = d.f32(std.select(input.rect.y, input.rect.w, corner.y > 0));
  return { position: d.vec4f(px / 128 - 1, 1 - py / 128, 0, 1), plan: input.plan };
});

const sampledSecondaryFragment = tgpu.fragmentFn({
  in: { position: d.builtin.position, plan: d.interpolate('flat', d.vec4i) },
  out: d.vec4f
})((input) => {
  'use gpu';
  // The scissor keeps the pixel inside the stamp's bounds, so both plan coordinates are non-negative.
  const byte = sampleTipPlanByte(
    d.u32(d.i32(input.position.x) + input.plan.y),
    d.u32(input.plan.x + d.i32(input.position.y) + input.plan.z)
  );
  // plan.w is the adaptive spacing ratio in 1/1024 units; the dual mask accumulates like a full-flow stamp.
  return d.vec4f(spacingCoverage(d.f32(std.max(byte, 0)) / 255, 1, d.f32(input.plan.w) / 1024));
});

const Coverage = d.struct({ paint: d.vec4f, mask: d.vec4f });

function shadeStamp(position: d.v4f, tipUv: d.v2f, dynamics: d.v4f, color: d.v4f) {
  'use gpu';
  const p = stampLayout.$.params;
  // Texture modes such as Height are nonlinear: averaging the tip before applying
  // them can erase fine ink entirely. Retain document-scale filtering for those tips.
  const bias = std.select(std.max(0, p.tipLodBias - std.log2(p.rasterScale)), 0, p.flags[flagsLane.texture]! > 0);
  const tip = stampEffects(
    std.textureSampleBias(stampLayout.$.tip, stampLayout.$.sampler, tipUv, bias).r,
    position,
    dynamics
  );
  const coverage = spacingCoverage(tip, dynamics.x, color.w);
  const flow = coverage * dynamics.x;
  const ceiling = std.select(0, dynamics.y, coverage > 0);
  // Approximate accumulation caps by transfer opacity, not by one tip's filtered
  // coverage. Repeated soft stamps must still be able to build dense pencil ink.
  // The per-stamp cap is the largest coverage any stamp left on the pixel. Widened spacing leaves fewer stamps to
  // take it from, so the cap sits halfway between the tip's own coverage and its spacing-compensated deposit.
  return Coverage({
    paint: d.vec4f(std.mul(color.rgb, flow), flow),
    mask: d.vec4f(
      coverage,
      ceiling,
      0,
      std.select((tip + coverage) * 0.5 * dynamics.y, ceiling, p.maskAccumulation === maskAccumulation.approximate)
    )
  });
}

function stampEffects(source: number, position: d.v4f, dynamics: d.v4f): number {
  'use gpu';
  const p = stampLayout.$.params;
  let coverage = source;
  // PSD/ABR applies Noise to the rasterized tip, before texture.
  if (p.flags[flagsLane.noise]! > 0) {
    const random = grain(position.x + p.origin[originLane.x]!, position.y + p.origin[originLane.y]!, dynamics.w);
    coverage = brushNoise(coverage, random);
  }
  if (p.flags[flagsLane.texture]! > 0 && p.flags[flagsLane.textureEachTip]! > 0) {
    const sample = std.textureLoad(stampLayout.$.pattern, d.vec2i(position.xy), 0).r;
    const tone = textureTone(sample, p.tone[toneLane.invert]!, p.tone[toneLane.brightness]!, p.tone[toneLane.contrast]!);
    coverage = textureCoverage(coverage, tone, p.texture[textureLane.mode]!, dynamics.z);
  }
  if (p.tone[toneLane.pencil]! > 0) {
    coverage = pencilCoverage(coverage);
  }
  return coverage;
}

const secondaryFragment = tgpu.fragmentFn({ in: { uv: d.vec2f, dynamics: d.vec4f, color: d.vec4f }, out: d.vec4f })((
  input
) => {
  'use gpu';
  const coverage = std.floor(std.textureSample(stampLayout.$.tip, stampLayout.$.sampler, input.uv).r * 255 + 0.5) / 255;
  return d.vec4f(spacingCoverage(coverage, 1, input.color.w));
});

const compositeFragment = tgpu.fragmentFn({ in: { position: d.builtin.position }, out: d.vec4f })((input) => {
  'use gpu';
  const xy = d.vec2i(std.div(input.position.xy, compositeLayout.$.params.rasterScale));
  return compositePixel(
    input.position,
    std.textureLoad(compositeLayout.$.paint, xy, 0),
    std.textureLoad(compositeLayout.$.mask, xy, 0)
  );
});

/** Preserve the intermediate rgba8unorm rounding even when coverage never leaves the shader. */
const directFragment = tgpu.fragmentFn({
  in: { position: d.builtin.position, uv: d.vec2f, dynamics: d.vec4f, color: d.vec4f },
  out: d.vec4f
})((input) => {
  'use gpu';
  const stamp = shadeStamp(input.position, input.uv, input.dynamics, input.color);
  const paint = std.unpack4x8unorm(std.pack4x8unorm(stamp.paint));
  const mask = std.unpack4x8unorm(std.pack4x8unorm(stamp.mask));
  return compositePixel(input.position, paint, mask);
});

/** Composites a stamp pixel onto the layer, keeping the layer's alpha when the stroke locks it. */
function compositePixel(position: d.v4f, paint: d.v4f, mask: d.v4f): d.v4f {
  'use gpu';
  const result = compositeUnlocked(position, paint, mask);
  if (compositeLayout.$.params.origin[originLane.alphaLock]! > 0) {
    return lockAlpha(std.textureLoad(compositeLayout.$.base, d.vec2i(position.xy), 0), result);
  }
  return result;
}

function compositeUnlocked(position: d.v4f, paint: d.v4f, mask: d.v4f): d.v4f {
  'use gpu';
  const p = compositeLayout.$.params;
  const xy = d.vec2i(position.xy);
  const base = std.textureLoad(compositeLayout.$.base, xy, 0);
  const blendMode = p.extra[extraLane.blendMode]!;
  const linear = p.origin[originLane.linearMixing]! > 0;
  const dualEnabled = p.flags[flagsLane.dual]! > 0;
  let alpha = d.f32(paint.a);
  // PSD/ABR caps each dab's accumulation by its transfer opacity, so a stroke of equal dabs ends at the cap times
  // its accumulated coverage, before stroke-wide texture and Dual Brush. Approximate masks keep the largest cap.
  if (p.maskAccumulation === maskAccumulation.approximate) {
    alpha *= mask.a;
  }
  if (p.flags[flagsLane.texture]! > 0 && p.flags[flagsLane.textureEachTip]! === 0) {
    const sample = std.textureLoad(compositeLayout.$.pattern, xy, 0).r;
    const tone = textureTone(sample, p.tone[toneLane.invert]!, p.tone[toneLane.brightness]!, p.tone[toneLane.contrast]!);
    alpha = textureCoverage(alpha, tone, p.texture[textureLane.mode]!, p.extra[extraLane.depth]!);
  }
  if (dualEnabled) {
    alpha = dualCoverage(alpha, std.textureLoad(compositeLayout.$.dual, xy, 0).r, p.extra[extraLane.dualMode]!);
  }
  // The legacy dynamic-opacity cap still needs destination-aware byte accumulation.
  // Global tool opacity is separate and applies after mask composition.
  if (p.tone[toneLane.pencil]! > 0) {
    alpha = pencilCoverage(alpha);
  }
  // PSD/ABR maps the completed mask through its Wet Edges table before stroke opacity, except for Dissolve.
  if (p.extra[extraLane.wetEdges]! > 0 && blendMode !== dissolveMode) {
    alpha = wetEdgesCoverage(alpha);
  }
  const opacity = std.select(mask.a, mask.g, dualEnabled && p.extra[extraLane.dualMode]! === dualHardMixMode);
  if (p.maskAccumulation === maskAccumulation.stamp) {
    alpha = std.min(alpha, opacity);
  }
  alpha *= p.compositeOpacity;
  if (blendMode === dissolveMode) {
    const noise = grain(position.x + p.origin[originLane.x]!, position.y + p.origin[originLane.y]!, 13.75);
    alpha = std.select(0, 1, noise < alpha);
  }
  let color = std.div(paint.rgb, std.max(0.00001, paint.a));
  if (p.maskAccumulation === maskAccumulation.fixedColor) {
    color = d.vec3f(p.maskColor.rgb);
  } else if (p.maskAccumulation === maskAccumulation.straightColor) {
    color = d.vec3f(paint.rgb);
  }
  const source = d.vec4f(std.mul(color, alpha), alpha);
  const tool = compositeLayout.$.pickupParams;
  if (tool.flags[pickupFlagsLane.active]! > 0) {
    // Sparse tips leave most covered rectangles empty. Sampling and working-space
    // conversion cannot affect a zero-coverage pixel, including transparent pickup.
    if (alpha <= 0) {
      return base;
    }
    const pickupUv = std.div(std.add(position.xy, tool.placement.xy), tool.placement.zw);
    if (pickupUv.x < tool.clip.x || pickupUv.y < tool.clip.y || pickupUv.x > tool.clip.z || pickupUv.y > tool.clip.w) {
      return base;
    }
    const mode = tool.flags[pickupFlagsLane.mode]!;
    const strength = tool.flags[pickupFlagsLane.strength]!;
    const picked = sampleMixing(
      compositeLayout.$.pickup,
      compositeLayout.$.pickupSampler,
      std.div(
        std.clamp(std.mul(pickupUv, tool.sampleSize), d.vec2f(0.5), std.sub(tool.sampleSize, d.vec2f(0.5))),
        d.vec2f(std.textureDimensions(compositeLayout.$.pickup))
      ),
      linear && mode === pickupMode.retouch
    );
    if (mode === pickupMode.history) {
      return std.mix(base, picked, alpha);
    }
    if (mode > pickupMode.retouch) {
      // The wells emit premultiplied paint. Flow/coverage modulates deposition;
      // transparent pickup must not erase existing canvas pixels.
      return mixerComposite(base, picked, alpha);
    }
    if (tool.flags[pickupFlagsLane.fingerPainting]! > 0) {
      return fingerPaintCompositeInSpace(base, color, alpha * strength, blendMode, linear);
    }
    return retouchCompositeInSpace(base, picked, alpha * strength, blendMode, linear);
  }
  if (blendMode === clearMode) {
    return std.mul(base, 1 - alpha);
  }
  if (blendMode === behindMode) {
    return std.add(base, std.mul(source, 1 - base.a));
  }
  if (blendMode <= dissolveMode && linear) {
    return linearSourceOver(base, source);
  }
  const cb = std.div(base.rgb, std.max(base.a, 0.00001));
  const mixed = paintBlend(cb, color, blendMode);
  const rgb = std.add(
    std.mul(base.rgb, 1 - alpha),
    std.mul(std.add(std.mul(color, 1 - base.a), std.mul(mixed, base.a)), alpha)
  );
  return d.vec4f(rgb, alpha + base.a * (1 - alpha));
}

/** Entry points exposed so tests can resolve WGSL without a device; not part of the package API. */
export const abrShaderEntryPoints = {
  vertex,
  fragment,
  maskSourceFragment,
  sampledTipVertex,
  sampledTipFragment,
  sampledSecondaryFragment,
  secondaryFragment,
  compositeFragment,
  directFragment
};
