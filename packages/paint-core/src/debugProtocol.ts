import type { AdjustmentSettings } from './adjustments';
import type { LayerEffect } from './layerEffects';
import type { GroupBlendMode } from './document';
import type { HalfRounding } from './layerStack';
import type { PaintIntentReplay } from './intentLog/replay';
import type { PaintIntentTape } from './intentLog/tape';

/** Integer, half-open pixel rectangle. Each probe specifies its coordinate space. */
export type PixelRect = { x: number; y: number; width: number; height: number };

/** Base64 row-major bytes with no row padding. `nonZero` counts nonzero RGBA alpha or mask coverage pixels. */
export type PixelReadout = PixelRect & { channels: 4 | 1; data: string; nonZero: number };

/**
 * The composed image of the primary canvas in backing pixels (see `readComposedPixels`), with its full `frame` size,
 * which is the canvas size times the render scale.
 */
export type ComposedReadout = PixelReadout & { frame: { width: number; height: number } };

/** One pixel as integer red, green, blue and alpha, 0–255. */
export type Rgba8 = [number, number, number, number];

/** The failure to trigger on the editor's actual renderer or storage. */
export type PaintDebugFault = 'device-lost' | 'renderer-error' | 'storage-error';

/** Per raster layer ID and mask ID, a map from tile key to canonical content hash. */
export type LayerTileHashes = Record<string, Record<string, string>>;

/** The runtime stage a settlement probe is waiting for. */
export type DebugProbePhase = 'draw' | 'overview' | 'observers' | 'gpu' | 'checkpoint';

/** Debug operations. Replay runs in an isolated runtime outside the live command queue. */
export type DebugProbe =
  | { kind: 'settle'; persisted: boolean }
  | { kind: 'document-hash' }
  | { kind: 'layer-tile-hashes' }
  | { kind: 'presented-pixels'; rect?: PixelRect }
  | { kind: 'composed-pixels'; rect?: PixelRect }
  | { kind: 'layer-pixels'; layerId: string; rect?: PixelRect; target: 'pixels' | 'mask' }
  | { kind: 'inspect-pixel'; x: number; y: number }
  | { kind: 'inject-fault'; fault: PaintDebugFault }
  | { kind: 'start-intents'; history?: boolean; seed?: number }
  | { kind: 'stop-intents' }
  | { kind: 'export-intents' }
  | { kind: 'replay-intents'; tape: unknown; presented?: PixelRect; document?: boolean };

/** Successful probe results, discriminated by the operation that produced them. */
export type DebugProbeReply =
  | { kind: 'settle'; drawing: boolean; pendingSaves: number }
  | { kind: 'document-hash'; hash: string }
  | { kind: 'layer-tile-hashes'; hashes: LayerTileHashes }
  | { kind: 'presented-pixels'; pixels: PixelReadout }
  | { kind: 'composed-pixels'; pixels: ComposedReadout }
  | { kind: 'layer-pixels'; pixels: PixelReadout }
  | { kind: 'inspect-pixel'; provenance: PixelProvenance }
  | { kind: 'inject-fault' }
  | { kind: 'start-intents' }
  | { kind: 'stop-intents' }
  | { kind: 'export-intents'; tape: PaintIntentTape }
  | { kind: 'replay-intents'; replay: PaintIntentReplay };

/**
 * Why one document pixel has its color: every node of the layer tree with what it stored at the pixel and what it
 * contributed, bottom to top, then the composite. All colors are `Rgba8`: premultiplied alpha, encoded sRGB, as
 * `readLayerPixels` returns them. The document is an endless canvas, so every safe integer pixel is in bounds.
 */
export type PixelProvenance = {
  /** The document revision the probe saw; probes run between edits, so it is the committed one. */
  revision: number;
  /** The `getDocumentHash` of that revision. */
  documentHash: string;
  point: { x: number; y: number };
  /** False for a pixel whose tile cannot be addressed exactly (beyond the safe integer range); then `layers` is empty. */
  inBounds: boolean;
  /** The pixel's tile and its offset inside the tile. */
  tile: { tx: number; ty: number; lx: number; ly: number };
  /** Every node, in the document's bottom-to-top order, folders right after their children. */
  layers: PixelProvenanceLayer[];
  /** What the editor holds on top of the committed document right now; `null` while nothing is in progress. */
  transient: PixelTransient | null;
  /**
   * The committed document's pixel after compositing, as the renderer resolves its 8-bit composed image, which the
   * canvas shows over the paper: premultiplied, encoded sRGB (also with `linearBlending`, which only decides the
   * blending space), without paper or overlays. Equals the last `compositedRgba` of the root level. Computed with the
   * screen's intermediate storage (16-bit float levels rounded as the device rounds them, an 8-bit masked clipping
   * base), so it matches the composed image to the byte except where the GPU's own float arithmetic rounds a value
   * across a level differently from the CPU's, a few bytes in a hundred thousand.
   */
  finalRgba: Rgba8;
  /** A self-contained bundle that reproduces `finalRgba`; see {@link PixelRepro}. */
  repro: PixelRepro;
};

/** One node's part in a {@link PixelProvenance}. */
export type PixelProvenanceLayer = {
  layerId: string;
  /** The folder the node is in; `null` at the root. */
  parentId: string | null;
  name: string;
  kind: 'raster' | 'group';
  /** The node's own flag; `shown` also accounts for hidden folders around it. */
  visible: boolean;
  /** Whether the node shows: it and every folder around it are visible. */
  shown: boolean;
  opacity: number;
  /** A folder's can also be `pass-through`. */
  blendMode: GroupBlendMode;
  alphaLock: boolean;
  /** The node the layer is clipped to; `null` when it is not clipped or has no base to clip to. */
  clippingBaseId: string | null;
  /** The hash of the tile holding the pixel, as `getLayerTileHashes` reports it; `null` without such a tile. */
  tileHash: string | null;
  /** The stored pixel of a raster layer, transparent without a tile; `null` for a folder. */
  rawRgba: Rgba8 | null;
  maskId: string | null;
  /** The hash of the mask tile holding the pixel; `null` without a mask or without such a tile. */
  maskTileHash: string | null;
  /** The mask's effective coverage here, 0–255, while the mask is enabled; `null` otherwise. */
  maskAlpha: number | null;
  /**
   * What the node adds before blending: a layer's pixel after its mask, clipping and opacity; for an isolated folder
   * what it composites onto its level, for a fading one its own level before the fade. Transparent when the node was
   * skipped (`drawn` false), and for a Pass Through folder, whose layers add themselves.
   */
  effectiveRgba: Rgba8;
  /** The composite of the node's level once the node is blended in; inside an isolated folder, the folder's level. */
  compositedRgba: Rgba8;
  /** Whether the compositor visited the node: hidden, zero-opacity and orphaned clipped layers are not drawn. */
  drawn: boolean;
};

/**
 * The editor's work in progress on top of the committed document. Its pixels are not part of `finalRgba`: a stroke
 * preview or a floating selection lives on the GPU until it commits.
 */
export type PixelTransient = {
  /** The open edit transaction, such as a stroke or a transform; absent when only a selection is being edited. */
  transaction?: { opId: number; kind: string };
  /** Whether a stroke is being drawn. */
  drawing: boolean;
  /** Whether pixels are lifted into a floating selection that is being moved or transformed. */
  editingSelection: boolean;
};

/**
 * Everything that decides one pixel of the composite, as JSON: the layer stack's metadata and the stored values at the
 * pixel. Replaying it, `replayPixelRepro` in `pixelProvenance`, must give `finalRgba` again, so a bug report can
 * become a regression test without the document.
 */
export type PixelRepro = {
  format: 'paint-pixel-repro';
  version: 1;
  /** The document is an endless canvas of tiles this many pixels wide. */
  document: {
    extent: 'unbounded';
    tileSize: number;
    linearBlending: boolean;
    halfRounding: HalfRounding;
    /**
     * True when `halfRounding` was assumed (`nearest-even`) because the GPU could not be measured, for example after
     * the device was lost; `finalRgba` may then differ from the screen by a level on a device that truncates.
     */
    halfRoundingAssumed: boolean;
  };
  point: { x: number; y: number };
  tile: { tx: number; ty: number; lx: number; ly: number };
  /** The nodes bottom to top, in the document's canonical order. */
  layers: PixelReproLayer[];
  finalRgba: Rgba8;
};

/** One node of a {@link PixelRepro}. */
export type PixelReproLayer = {
  id: string;
  parentId: string | null;
  kind: 'raster' | 'group';
  name: string;
  visible: boolean;
  opacity: number;
  blendMode: GroupBlendMode;
  /** Present when not full; see `Layer.fill`. */
  fill?: number;
  /** Present when set; see `Layer.clipsApart`. */
  clipsApart?: true;
  clipping: boolean;
  alphaLock: boolean;
  /** The stored pixel; transparent for a layer with no tile there, `null` for a folder. */
  rgba: Rgba8 | null;
  /** Whether the layer has a tile at the pixel at all; a layer without one is not drawn. */
  hasTile: boolean;
  mask: { id: string; enabled: boolean; linked: boolean; inverted: boolean; outside: number; coverage: number } | null;
  /** The layer effects that show, bottom first, each with its coverage at the pixel, 0–255. */
  effects?: { effect: LayerEffect; coverage: number }[];
  /** Present when set; see `Layer.alphaFills`. */
  alphaFills?: true;
  /**
   * What an adjustment layer recolors with: its settings where Paint can edit them, else its `ColorTable`, bytes in
   * base64.
   */
  adjustment?: { settings: AdjustmentSettings } | { ramp: string; cube?: { side: number; colors: string } };
};

/**
 * Largest RGBA byte count a debug presented readback may allocate.
 * Base64 of this many bytes, plus a 64 KiB envelope, fits in a 100 MiB DevTools payload.
 */
export const maxPresentedReadbackBytes = 78_594_048;

/** Raw RGBA bytes of a presented readback. Non-finite or negative sizes do not fit. */
export function presentedReadbackBytes(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) {
    return Number.POSITIVE_INFINITY;
  }

  const bytes = width * height * 4;
  return Number.isFinite(bytes) ? bytes : Number.POSITIVE_INFINITY;
}

/** Whether `width`×`height` RGBA bytes stay within {@link maxPresentedReadbackBytes}. */
export function presentedReadbackFits(width: number, height: number) {
  return presentedReadbackBytes(width, height) <= maxPresentedReadbackBytes;
}
