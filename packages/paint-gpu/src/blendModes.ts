/**
 * The blend modes of layers and folders, Photoshop's 27, in the order of the composite shaders' mode index
 * (`settings.y`). The first four are what `compositeFragment` blends; the others need `blendFragment`.
 */
export const blendModes = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'dissolve',
  'darken',
  'color-burn',
  'linear-burn',
  'darker-color',
  'lighten',
  'color-dodge',
  'linear-dodge',
  'lighter-color',
  'soft-light',
  'hard-light',
  'vivid-light',
  'linear-light',
  'pin-light',
  'hard-mix',
  'difference',
  'exclusion',
  'subtract',
  'divide',
  'hue',
  'saturation',
  'color',
  'luminosity'
] as const;

export type BlendMode = (typeof blendModes)[number];

/** Whether `compositeFragment` blends the mode with index `mode`; the others take `blendFragment`. */
export function isBasicBlend(mode: number): boolean {
  return mode < 4;
}

/**
 * Whether Fill acts inside the blend of `blend` rather than as opacity: Color Burn, Linear Burn, Color Dodge, Linear
 * Dodge, Vivid Light, Linear Light, Hard Mix and Difference, as in Photoshop. In every other mode Fill and opacity
 * multiply.
 */
export function fillShapesBlend(blend: string): boolean {
  return fillModes.has(blend);
}

const fillModes = new Set<string>([
  'color-burn',
  'linear-burn',
  'color-dodge',
  'linear-dodge',
  'vivid-light',
  'linear-light',
  'hard-mix',
  'difference'
] satisfies BlendMode[]);

/**
 * Dissolve's 16,384 threshold bytes: a Park–Miller generator from seed 1, two states dropped, then bits 6 to 13 of
 * each state. A document pixel reads the entry its {@link dissolveIndex} names.
 */
export function dissolveNoise(): Uint8Array {
  if (!noise) {
    noise = new Uint8Array(16384);
    const next = (state: number) => Number((BigInt(state) * 16807n) % 2147483647n);
    let state = next(next(1));
    for (let index = 0; index < noise.length; index++) {
      state = next(state);
      noise[index] = (state >>> 6) & 255;
    }
  }

  return noise;
}

let noise: Uint8Array | undefined;

/** The entry of {@link dissolveNoise} for document pixel `x`, `y` in the Dissolve stage whose origin is `stage`. */
export function dissolveIndex(x: number, y: number, stage: readonly [number, number]): number {
  return hash((x + stage[0]) ^ hash(y + stage[1])) & 16383;
}

function hash(value: number) {
  return (Math.imul(value, 0x41c64e6d) + 12345) >>> 3;
}

/** Noise origins of Dissolve's stages: the layer's own coverage, its opacity and its Fill are thresholded apart. */
export const dissolveStages = { shape: [37, 193], opacity: [181, 43], fill: [0, 0] } as const;
