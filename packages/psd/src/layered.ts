import type { PsdAdjustmentSettings, PsdLayerDecoration, PsdLayeredDocument, PsdLayerEffect } from '../wasm/psd_codec_wasm.js';
import { loadPsd } from './index';

export type {
  PsdAdjustmentSettings,
  PsdAdjustmentTable,
  PsdContour,
  PsdCurve,
  PsdLayerDecoration,
  PsdLayeredDocument,
  PsdLayerEffect,
  PsdLayerNode,
  PsdNodeMask
} from '../wasm/psd_codec_wasm.js';

/**
 * Reads a PSD or PSB of any color mode and depth as 8-bit sRGB layers and folders, with their masks and blending and
 * a list of what each node has beyond them. The document's `source` keeps the rest for {@link decoratePsdLayers}.
 * Loads the codec on first use. Throws a readable error for damaged files.
 */
export async function readPsdLayers(bytes: ArrayBuffer | Uint8Array): Promise<PsdLayeredDocument> {
  const codec = await loadPsd();
  return codec.readPsdLayers(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

/**
 * Turns the output of `writePsd` into a layered document. `decorations` holds one entry per record: a folder is an
 * empty record above its contents, with another empty record below them as its end marker. With `source`, from
 * {@link readPsdLayers}, everything the caller does not edit comes back: effects, Blend If, patterns, linked files,
 * guides and the color profile, and text, smart objects, shapes, fills and mask settings where the pixels or the
 * coverage are still the ones read. `sameCanvas` tells whether the canvas has the source's origin and size.
 */
export async function decoratePsdLayers(
  file: Uint8Array,
  decorations: readonly PsdLayerDecoration[],
  source: Uint8Array | undefined,
  sameCanvas: boolean
): Promise<Uint8Array> {
  const codec = await loadPsd();
  return codec.decoratePsdLayers(file, decorations, source, sameCanvas);
}

/**
 * Samples what adjustment layer `record` of `source` makes of colors; undefined for one the codec cannot render.
 */
export async function psdAdjustmentTable(source: Uint8Array, record: number) {
  const codec = await loadPsd();
  return codec.psdAdjustmentTable(source, record);
}

/** Samples what an adjustment with `settings` makes of colors. Throws for settings out of their ranges. */
export async function psdSettingsTable(settings: PsdAdjustmentSettings) {
  const codec = await loadPsd();
  return codec.psdSettingsTable(settings);
}

/** Draws layer effects from the shape of the layer they are on. */
export type PsdEffectPainter = {
  /** How far from a pixel, in pixels along each axis, the shape can change `effect` there. */
  reach(effect: PsdLayerEffect): number;
  /**
   * The coverage of `effect`, before its opacity, in a window `width` pixels wide of a layer whose shape there, alpha
   * times mask, is `shape`. Pixels closer than `reach` to the window's edges are not the layer's own.
   */
  coverage(effect: PsdLayerEffect, shape: Uint8Array, width: number): Uint8Array;
};

/** Loads the codec on first use. The painter's methods throw for settings out of their ranges. */
export async function psdEffectPainter(): Promise<PsdEffectPainter> {
  const codec = await loadPsd();
  return { reach: codec.psdEffectReach, coverage: codec.psdEffectCoverage };
}
