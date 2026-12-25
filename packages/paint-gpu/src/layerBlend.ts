/**
 * Full-viewport compositing of a layer in any of `blendModes`, with a mask, clipping and Fill. Drawings that use only
 * the first four modes keep the smaller `compositeFragment`.
 * @module
 */

import { d, std, tgpu, type TgpuRoot } from 'typegpu';
import { dissolveNoise } from './blendModes';
import { decodePremultiplied, encodePremultiplied } from './colorMixing';

/**
 * How a layer blends. `flags` adds 1 for a layer clipped by `clip`'s alpha, 2 for an inverted mask, 4 for a layer
 * scaled by `mask`, 8 for one whose own transparency joins Fill inside the blend (in the modes `fillShapesBlend`
 * names), 16 for an adjustment, which has no pixels but recolors `base` through `table`, 32 for a table with a cube,
 * 64 for a clipped layer that lies within the shape `base` fills, `clip`'s alpha, rather than being multiplied by
 * it: the two are composited as if the shape were opaque and take its alpha after, 128 for a layer effect, which is
 * `color` at the alpha of `mask`, or opaque without one, and 256 for the content of a layer with effects, which blends
 * as if it were opaque wherever it has any alpha. `linear` blends in linear light, as
 * `compositeLayout` says. A backing pixel's document position is `origin + x * stepX + y * stepY`, which keeps
 * Dissolve's grain on the drawing.
 */
export const BlendSettings = d.struct({
  opacity: d.f32,
  mode: d.f32,
  flags: d.f32,
  linear: d.f32,
  origin: d.vec2f,
  stepX: d.vec2f,
  stepY: d.vec2f,
  fill: d.f32,
  color: d.vec3f
});

export const blendLayout = tgpu.bindGroupLayout({
  base: { texture: d.texture2d() },
  layer: { texture: d.texture2d() },
  clip: { texture: d.texture2d() },
  mask: { texture: d.texture2d() },
  /** An adjustment's colors: the cube as `side` slices of blue side by side, over a last row with the 256 grays. */
  table: { texture: d.texture2d() },
  settings: { uniform: BlendSettings },
  noise: { storage: d.arrayOf(d.u32, 16384) }
});

/** Makes the buffer `blendLayout.noise` binds. The caller destroys it. */
export function createDissolveNoise(root: TgpuRoot) {
  return root.createBuffer(d.arrayOf(d.u32, 16384), [...dissolveNoise()]).$usage('storage');
}

/**
 * Composites `layer` onto `base`, both premultiplied sRGB. `compositePixel` and `adjustPixel` of paint-core's
 * `blendMath` are the CPU port; keep the two in step.
 */
export const blendFragment = tgpu.fragmentFn({ in: { position: d.builtin.position }, out: d.vec4f })((input) => {
  'use gpu';
  const pixel = d.vec2i(input.position.xy);
  const settings = blendLayout.$.settings;
  const flags = d.u32(settings.flags);
  const stored = std.textureLoad(blendLayout.$.base, pixel, 0);
  /** The alpha of the shape a clipped layer lies within; 1 elsewhere. */
  let shape = d.f32(1);
  let coverage = d.f32(1);
  if ((flags & 4) !== 0) {
    coverage = std.textureLoad(blendLayout.$.mask, pixel, 0).x;
    if ((flags & 2) !== 0) {
      coverage = 1 - coverage;
    }
  }
  if ((flags & 1) !== 0) {
    const clip = std.textureLoad(blendLayout.$.clip, pixel, 0).a;
    if ((flags & 64) !== 0) {
      if (clip <= 0) {
        return stored;
      }
      // Rounding must not take the base past an opaque shape.
      shape = std.max(clip, stored.a);
    } else {
      coverage *= clip;
    }
  }
  const encodedBase = std.div(stored, shape);

  let encodedSource = std.textureLoad(blendLayout.$.layer, pixel, 0);
  if ((flags & 128) !== 0) {
    encodedSource = std.mul(d.vec4f(settings.color, 1), coverage);
    coverage = 1;
  }
  if ((flags & 256) !== 0 && encodedSource.a > 0) {
    encodedSource = std.div(encodedSource, encodedSource.a);
  }
  if ((flags & 16) !== 0) {
    encodedSource = d.vec4f(0);
    if (encodedBase.a > 0) {
      const color = std.clamp(std.div(encodedBase.rgb, encodedBase.a), d.vec3f(0), d.vec3f(1));
      encodedSource = d.vec4f(adjusted(color, (flags & 32) !== 0), 1);
    }
  }
  if (encodedSource.a * coverage <= 0 || settings.opacity <= 0 || settings.fill <= 0) {
    return stored;
  }

  const linear = settings.linear > 0.5;
  const base = std.select(encodedBase, decodePremultiplied(encodedBase), linear);
  const source = std.select(encodedSource, decodePremultiplied(encodedSource), linear);
  const cb = std.div(base.rgb, std.max(base.a, 0.000001));
  const cs = std.div(source.rgb, std.max(source.a, 0.000001));
  const mode = d.i32(settings.mode);
  let weight = source.a * coverage * settings.opacity;
  let fill = settings.fill;
  if ((flags & 8) !== 0) {
    weight = coverage * settings.opacity;
    fill *= source.a;
  }
  if (mode === 4) {
    const place = std.add(
      settings.origin,
      std.add(std.mul(settings.stepX, input.position.x), std.mul(settings.stepY, input.position.y))
    );
    const cell = d.vec2i(std.floor(place));
    if (
      grain(cell, 37, 193) > source.a * coverage * 255 + 0.5 ||
      grain(cell, 181, 43) > settings.opacity * 255 + 0.5 ||
      grain(cell, 0, 0) > settings.fill * 255 + 0.5
    ) {
      return stored;
    }
    weight = 1;
    fill = 1;
  }
  const blend = blendColors(mode, cb, cs, fill);
  if ((flags & 16) !== 0) {
    // An adjustment recolors what is there and leaves its coverage.
    const recolored = d.vec4f(std.mul(std.mix(cb, blend, weight), base.a), base.a);
    return std.mul(std.select(recolored, encodePremultiplied(recolored), linear), shape);
  }
  const rgb = std.add(
    std.mul(base.rgb, 1 - weight),
    std.mul(std.add(std.mul(cs, fill * (1 - base.a)), std.mul(blend, base.a)), weight)
  );
  const total = base.a + fill * (1 - base.a);
  const result = d.vec4f(rgb, base.a * (1 - weight) + total * weight);
  return std.mul(std.select(result, encodePremultiplied(result), linear), shape);
});

/** What the adjustment table makes of straight encoded `color`. */
function adjusted(color: d.v3f, cube: boolean) {
  'use gpu';
  const size = std.textureDimensions(blendLayout.$.table);
  if (!cube) {
    const row = d.i32(size.y) - 1;
    const place = std.mul(color, 255);
    const low = d.vec3i(std.floor(place));
    const high = std.min(std.add(low, d.vec3i(1)), d.vec3i(255));
    const from = d.vec3f(gray(low.x, row).x, gray(low.y, row).y, gray(low.z, row).z);
    const to = d.vec3f(gray(high.x, row).x, gray(high.y, row).y, gray(high.z, row).z);
    return std.mix(from, to, std.fract(place));
  }

  const side = d.i32(size.y) - 1;
  const place = std.mul(color, d.f32(side - 1));
  const cell = std.min(d.vec3i(std.floor(place)), d.vec3i(side - 2));
  const part = std.sub(place, d.vec3f(cell));
  return std.mix(slice(cell, part, side), slice(std.add(cell, d.vec3i(0, 0, 1)), part, side), part.z);
}

/** The table's color at `cell` and its neighbors towards more red and green, interpolated by `part`. */
function slice(cell: d.v3i, part: d.v3f, side: number) {
  'use gpu';
  const corner = d.vec2i(cell.z * side + cell.x, cell.y);
  const near = std.mix(
    std.textureLoad(blendLayout.$.table, corner, 0).rgb,
    std.textureLoad(blendLayout.$.table, std.add(corner, d.vec2i(1, 0)), 0).rgb,
    part.x
  );
  const far = std.mix(
    std.textureLoad(blendLayout.$.table, std.add(corner, d.vec2i(0, 1)), 0).rgb,
    std.textureLoad(blendLayout.$.table, std.add(corner, d.vec2i(1, 1)), 0).rgb,
    part.x
  );
  return std.mix(near, far, part.y);
}

function gray(level: number, row: number) {
  'use gpu';
  return std.textureLoad(blendLayout.$.table, d.vec2i(level, row), 0).rgb;
}

/** The Dissolve threshold, 0–255, of document pixel `cell` in the stage with origin `x`, `y`. */
function grain(cell: d.v2i, x: number, y: number) {
  'use gpu';
  const inner = hash(d.u32(cell.y) + d.u32(y));
  const index = hash((d.u32(cell.x) + d.u32(x)) ^ inner) & 16383;
  return d.f32(blendLayout.$.noise[index]!);
}

const hash = tgpu.fn([d.u32], d.u32)`(value: u32) -> u32 { return (value * 0x41c64e6du + 12345u) >> 3u; }`;

/** The blend of straight `cs` over opaque `cb` at Fill `fill`; mode indices are those of `blendModes`. */
const blendColors = tgpu.fn(
  [d.i32, d.vec3f, d.vec3f, d.f32],
  d.vec3f
)((mode, cb, cs, fill) => {
  'use gpu';
  if (mode === 8 || mode === 12 || mode >= 23) {
    return std.mix(cb, wholeColor(mode, cb, cs), fill);
  }

  return d.vec3f(
    blendChannel(mode, cb.x, cs.x, fill),
    blendChannel(mode, cb.y, cs.y, fill),
    blendChannel(mode, cb.z, cs.z, fill)
  );
});

const blendChannel = tgpu.fn(
  [d.i32, d.f32, d.f32, d.f32],
  d.f32
)((mode, b, s, fill) => {
  'use gpu';
  if (mode === 6) {
    return burn(b, 1 - (1 - s) * fill);
  }
  if (mode === 7) {
    return std.max(b - (1 - s) * fill, 0);
  }
  if (mode === 10) {
    return dodge(b, s * fill);
  }
  if (mode === 11) {
    return std.min(b + s * fill, 1);
  }
  if (mode === 15) {
    if (s < 0.5) {
      if (s <= 0 && fill >= 1) {
        return 0;
      }
      return burn(b, 1 - (1 - 2 * s) * fill);
    }
    if (s >= 1 && fill >= 1) {
      return 1;
    }
    return dodge(b, (2 * s - 1) * fill);
  }
  if (mode === 16) {
    return std.clamp(b + (2 * s - 1) * fill, 0, 1);
  }
  if (mode === 18) {
    if (fill >= 1) {
      // Half a level either side keeps the exact threshold from flickering with float rounding.
      return std.select(d.f32(0), d.f32(1), b + s > std.select(d.f32(1.00196), d.f32(0.99804), s < 0.5));
    }
    const k = (fill * 254) / 255;
    return std.clamp((b + s * k - k) / (1 - k), 0, 1);
  }
  if (mode === 19) {
    return std.abs(b - s * fill);
  }

  let blended = s;
  if (mode === 1) {
    blended = b * s;
  } else if (mode === 2) {
    blended = b + s - b * s;
  } else if (mode === 3) {
    blended = hardLight(s, b);
  } else if (mode === 5) {
    blended = std.min(b, s);
  } else if (mode === 9) {
    blended = std.max(b, s);
  } else if (mode === 13) {
    blended = softLight(b, s);
  } else if (mode === 14) {
    blended = hardLight(b, s);
  } else if (mode === 17) {
    blended = std.select(std.max(b, 2 * s - 1), std.min(b, 2 * s), s < 0.5);
  } else if (mode === 20) {
    blended = b + s - 2 * b * s;
  } else if (mode === 21) {
    blended = std.max(b - s, 0);
  } else if (mode === 22) {
    blended = divide(b, s);
  }
  return b + (blended - b) * fill;
});

const burn = tgpu.fn(
  [d.f32, d.f32],
  d.f32
)((b, s) => {
  'use gpu';
  if (s <= 0) {
    return std.select(d.f32(0), d.f32(1), b >= 1);
  }

  return 1 - std.min((1 - b) / s, 1);
});

const dodge = tgpu.fn(
  [d.f32, d.f32],
  d.f32
)((b, s) => {
  'use gpu';
  if (s >= 1) {
    return std.select(d.f32(0), d.f32(1), b > 0);
  }

  return std.min(b / (1 - s), 1);
});

const divide = tgpu.fn(
  [d.f32, d.f32],
  d.f32
)((b, s) => {
  'use gpu';
  if (s <= 0) {
    return std.select(d.f32(0), d.f32(1), b > 0);
  }

  return std.min(b / s, 1);
});

const hardLight = tgpu.fn(
  [d.f32, d.f32],
  d.f32
)((b, s) => {
  'use gpu';
  return std.select(1 - 2 * (1 - b) * (1 - s), 2 * b * s, s <= 0.5);
});

const softLight = tgpu.fn(
  [d.f32, d.f32],
  d.f32
)((b, s) => {
  'use gpu';
  if (s < 0.5) {
    return b - (1 - 2 * s) * b * (1 - b);
  }

  let curve = std.sqrt(std.max(b, 0));
  if (b <= 0.25) {
    curve = ((16 * b - 12) * b + 4) * b;
  }
  return b + (2 * s - 1) * (curve - b);
});

/** Darker Color, Lighter Color, Hue, Saturation, Color and Luminosity. */
const wholeColor = tgpu.fn(
  [d.i32, d.vec3f, d.vec3f],
  d.vec3f
)((mode, b, s) => {
  'use gpu';
  const bl = luminance(b);
  const sl = luminance(s);
  if (mode === 8) {
    return std.select(b, s, sl < bl);
  }
  if (mode === 12) {
    return std.select(b, s, sl > bl);
  }
  if (mode === 23) {
    return withLuminance(withSaturation(s, chroma(b)), bl);
  }
  if (mode === 24) {
    return withLuminance(withSaturation(b, chroma(s)), bl);
  }
  if (mode === 25) {
    return withLuminance(s, bl);
  }

  return withLuminance(b, sl);
});

const luminance = tgpu.fn(
  [d.vec3f],
  d.f32
)((color) => {
  'use gpu';
  return std.dot(color, d.vec3f(0.3, 0.59, 0.11));
});

const chroma = tgpu.fn(
  [d.vec3f],
  d.f32
)((color) => {
  'use gpu';
  return std.max(color.x, std.max(color.y, color.z)) - std.min(color.x, std.min(color.y, color.z));
});

const withSaturation = tgpu.fn(
  [d.vec3f, d.f32],
  d.vec3f
)((color, saturation) => {
  'use gpu';
  const low = std.min(color.x, std.min(color.y, color.z));
  const range = chroma(color);
  if (range <= 0.00001) {
    return d.vec3f(0);
  }

  return std.mul(std.sub(color, d.vec3f(low)), saturation / range);
});

const withLuminance = tgpu.fn(
  [d.vec3f, d.f32],
  d.vec3f
)((color, target) => {
  'use gpu';
  let shifted = std.add(color, d.vec3f(target - luminance(color)));
  const low = std.min(shifted.x, std.min(shifted.y, shifted.z));
  const high = std.max(shifted.x, std.max(shifted.y, shifted.z));
  if (low < 0) {
    shifted = std.add(d.vec3f(target), std.mul(std.sub(shifted, d.vec3f(target)), target / (target - low)));
  }
  if (high > 1) {
    shifted = std.add(d.vec3f(target), std.mul(std.sub(shifted, d.vec3f(target)), (1 - target) / (high - target)));
  }
  return shifted;
});
