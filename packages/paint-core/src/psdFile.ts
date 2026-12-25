import { blendModes } from '@app-game/paint-gpu/blendModes';
import {
  decoratePsdLayers,
  psdAdjustmentTable,
  readPsdLayers,
  writePsd,
  type PsdBlend,
  type PsdDocument,
  type PsdLayer,
  type PsdLayerDecoration,
  type PsdLayerNode,
  type PsdNewDocumentContext,
  type PsdNodeMask
} from '@app-game/psd';
import { openPsd, type PsdBudgetOptions, type PsdViewerDocument } from '@app-game/psd/viewer';
import { TILE_SIZE } from './brush';
import type { Camera, ViewSize } from './camera';
import type { ColorTable } from './colorTable';
import {
  MAX_LAYERS,
  type BlendMode,
  type DocumentNode,
  type Layer,
  type LayerGroup,
  type PsdOrigin,
  type PsdSource
} from './document';
import { imageTiles } from './imageTiles';
import { coverageTile, effectiveCoverage, MASK_TILE_PIXELS, maskCoverage, type LayerMask } from './layerMask';
import type { DocumentRect } from './layersInView';
import { composeStack, quantized, tileSources } from './layerStack';
import { layerTree, MAX_FOLDERS, parentKey, shownLayers } from './layerTree';
import { packTile, TILE_BYTES, unpackTile, type TileData } from './tilePixels';
import { writeLargePsd } from './writeLargePsd';

/**
 * Exports the layer tree `nodes` as a layered Photoshop document of `region`. Without one, the canvas is that of the
 * Photoshop document the drawing was opened from (`options.source`), else the bounds of everything drawn. Folders,
 * masks, clipping, blend modes and Fill are written as they are. With `options.source`, everything Paint does not edit
 * goes back into the file: layer effects, adjustments and the document's own settings, and text, smart objects, shapes
 * and mask settings where the pixels or the mask are still the ones opened; its layers keep pixels outside the canvas,
 * which are cropped otherwise. A canvas over 30,000 pixels on a side is written as PSB.
 *
 * The flattened image in the file shows the drawing. For a stack of ordinary layers it is what Photoshop composites
 * from them, with its byte opacity and `linearBlending`; Photoshop's application preference must match that setting
 * when recompositing the file. Otherwise, and where the codec cannot do that exactly, `options.compose` gives it, by
 * default Paint's own CPU compositor.
 *
 * `context` selects complete first-save creation; its caller-owned IDs and layer clocks follow `psdRecords`, hidden
 * and empty layers and folder ends included. Omission retains the codec's identity-only compatibility mode. Invalid
 * complete-mode operands throw PsdWriteError; supplied context is never replaced with legacy defaults.
 *
 * Decodes one layer at a time. The writer still needs straight RGBA storage for the layers and the merged canvas;
 * large exports encode these separately. Throws when there is nothing to export or the canvas is larger than a PSB
 * allows, and PsdExportCompositeError when a pixel buffer cannot fit the WASM32 writer.
 */
export async function writePsdFile(
  nodes: readonly DocumentNode[],
  read: (data: TileData) => Promise<Uint8Array>,
  region?: DocumentRect,
  linearBlending = true,
  context?: PsdNewDocumentContext,
  options: {
    source?: PsdSource;
    /** Premultiplied RGBA of the drawing in `rect`, at most {@link composeSide} pixels on a side, as the canvas shows it. */
    compose?: (rect: DocumentRect) => Promise<Uint8Array>;
  } = {}
): Promise<Blob> {
  const { source } = options;
  const records = psdRecords(nodes);
  const psdLayers: PsdLayer[] = [];
  let canvas = region ?? (source && { left: 0, top: 0, width: source.width, height: source.height });
  const crop = source ? undefined : canvas;
  let drawing = canvas;
  let retainedBytes = 0;

  for (const { node, end } of records) {
    if (node.kind === 'group') {
      psdLayers.push(folderRecord(node, end));
      continue;
    }

    const tiles = new Map<string, Uint8Array>();
    for (const [key, data] of node.tiles) {
      if (data instanceof Uint8Array) {
        retainedBytes += data.byteLength;
      }

      tiles.set(key, unpackTile(data instanceof Uint8Array ? data : await read(data)));
    }

    const drawn = alphaBounds(tiles);
    const bounds = crop ? intersect(drawn, crop) : drawn;
    if (!canvas) {
      drawing = unionBounds(drawing, drawn);
    }

    const pixels = bounds ? straightPixels(tiles, bounds) : new Uint8Array();
    retainedBytes += pixels.byteLength;
    psdLayers.push({
      name: node.name,
      left: bounds?.left ?? 0,
      top: bounds?.top ?? 0,
      width: bounds?.width ?? 0,
      height: bounds?.height ?? 0,
      pixels,
      opacity: node.opacity,
      ...(node.fill === undefined ? {} : { fill: node.fill }),
      visible: node.visible,
      blend: psdBlend(node.blend),
      clipping: !!node.clipping,
      transparencyLocked: !!node.alphaLock
    });
  }

  canvas ??= drawing;
  if (!canvas || canvas.width < 1 || canvas.height < 1) {
    throw new Error('There is nothing to export yet.');
  }

  for (const layer of psdLayers) {
    if (layer.width) {
      layer.left -= canvas.left;
      layer.top -= canvas.top;
    }
  }

  const ordinary = records.every(({ node }) => isOrdinary(node));
  const decorations: PsdLayerDecoration[] = [];
  if (!ordinary) {
    for (const { node, end } of records) {
      decorations.push(end ? { section: 'folderEnd' } : await decoration(node, canvas, read));
    }
  }

  const composite = allocatePixels(canvas);
  const document = { width: canvas.width, height: canvas.height, layers: psdLayers };
  if (
    !(
      ordinary &&
      (await compositeOrdinary(document, composite, retainedBytes + composite.byteLength, linearBlending, context))
    )
  ) {
    await composeCanvas(composite, canvas, options.compose ?? cpuComposer(nodes, read, linearBlending));
  }

  const sourceBytes = source && !ordinary ? await joinSource(source, read) : undefined;
  const sameCanvas =
    !!source &&
    canvas.left === 0 &&
    canvas.top === 0 &&
    canvas.width === source.width &&
    canvas.height === source.height;
  const decorate = ordinary
    ? undefined
    : (file: Uint8Array) => decoratePsdLayers(file, decorations, sourceBytes, sameCanvas);

  // Split at the viewer's default 128 MiB allocation boundary, before a dense 8K write can exhaust WASM32.
  if (composite.byteLength >= 128 * 1024 * 1024) {
    return writeLargePsd(document, composite, context, decorate);
  }

  const flat = await writePsd(document, composite, context);
  const final = decorate ? await decorate(flat) : flat;
  return new Blob([final as Uint8Array<ArrayBuffer>], { type: 'image/vnd.adobe.photoshop' });
}

/** The longest side of an area `writePsdFile` asks its `compose` for. */
export const composeSide = 2048;

/**
 * The records a Photoshop document gets for `nodes`, bottom first: one for each layer, and for a folder two around its
 * contents, its `end` below them and its own above.
 */
export function psdRecords(nodes: readonly DocumentNode[]): { node: DocumentNode; end: boolean }[] {
  const { children } = layerTree(nodes);
  const records: { node: DocumentNode; end: boolean }[] = [];
  const write = (key: string) => {
    for (const node of children.get(key)!) {
      if (node.kind === 'group') {
        records.push({ node, end: true });
        write(node.id);
      }

      records.push({ node, end: false });
    }
  };
  write(parentKey(undefined));
  return records;
}

/** A folder's own record of the flat document, or its end marker: neither has pixels. */
function folderRecord(folder: LayerGroup, end: boolean): PsdLayer {
  const empty = {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    pixels: new Uint8Array(),
    clipping: false,
    transparencyLocked: false
  };
  if (end) {
    return { ...empty, name: '</Layer group>', opacity: 1, visible: true, blend: 'normal' };
  }

  return {
    ...empty,
    name: folder.name,
    opacity: folder.opacity,
    ...(folder.fill === undefined ? {} : { fill: folder.fill }),
    visible: folder.visible,
    blend: folder.blend === 'pass-through' ? 'normal' : psdBlend(folder.blend)
  };
}

/** Whether a flat document says all there is about `node`. */
function isOrdinary(node: DocumentNode) {
  return node.kind !== 'group' && !node.mask && !node.adjustment && !node.alphaFills && !node.clipsApart && !node.psd;
}

/** What `node`'s record has beyond the flat document's: its folder, mask and further blending, relative to `canvas`. */
async function decoration(
  node: DocumentNode,
  canvas: DocumentRect,
  read: (data: TileData) => Promise<Uint8Array>
): Promise<PsdLayerDecoration> {
  return {
    ...(node.kind === 'group' ? { section: 'openFolder' as const, passThrough: node.blend === 'pass-through' } : {}),
    clipsApart: !!node.clipsApart,
    alphaFills: !!node.alphaFills,
    ...(node.mask ? { mask: await psdMask(node.mask, canvas, read) } : {}),
    ...(node.kind !== 'group' && node.adjustmentSettings ? { settings: node.adjustmentSettings } : {}),
    ...(node.psd ? { record: node.psd.record } : {})
  };
}

/**
 * `mask` as the format has it: its effective coverage, trimmed to where it differs from the coverage outside, which can
 * only be 0 or 255. A mask with another one is written out over the canvas.
 */
async function psdMask(
  mask: LayerMask,
  canvas: DocumentRect,
  read: (data: TileData) => Promise<Uint8Array>
): Promise<PsdNodeMask> {
  const tiles = new Map<string, Uint8Array>();
  for (const [key, data] of mask.tiles) {
    tiles.set(key, maskCoverage(data instanceof Uint8Array ? data : await read(data), mask.outside));
  }

  const stored = mask.outside === 0 || mask.outside === 255;
  const drawn = tileBounds(tiles, (tile, index) => tile[index] !== mask.outside);
  const rect = (stored ? drawn : unionBounds(canvas, drawn)) ?? {
    left: canvas.left,
    top: canvas.top,
    width: 0,
    height: 0
  };
  const pixels = new Uint8Array(rect.width * rect.height).fill(effectiveCoverage(mask.outside, mask.inverted));
  copyTiles(tiles, rect, (tile, from, to) => {
    pixels[to] = effectiveCoverage(tile[from]!, mask.inverted);
  });
  return {
    left: rect.left - canvas.left,
    top: rect.top - canvas.top,
    width: rect.width,
    height: rect.height,
    pixels,
    outside: effectiveCoverage(stored ? mask.outside : 255, mask.inverted),
    enabled: mask.enabled,
    linked: mask.linked
  };
}

/** Fills straight RGBA `composite` of `canvas` with what `compose` gives for its parts. */
async function composeCanvas(
  composite: Uint8Array,
  canvas: DocumentRect,
  compose: (rect: DocumentRect) => Promise<Uint8Array>
) {
  for (let y = 0; y < canvas.height; y += composeSide) {
    for (let x = 0; x < canvas.width; x += composeSide) {
      const width = Math.min(composeSide, canvas.width - x);
      const height = Math.min(composeSide, canvas.height - y);
      const part = await compose({ left: canvas.left + x, top: canvas.top + y, width, height });
      for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
          straighten(part, (row * width + column) * 4, composite, ((y + row) * canvas.width + x + column) * 4);
        }
      }
    }
  }
}

/** Composites `nodes` tile by tile on the CPU, as the canvas shows them. */
function cpuComposer(nodes: readonly DocumentNode[], read: (data: TileData) => Promise<Uint8Array>, linear: boolean) {
  const layers = shownLayers(nodes);
  const load = async (data: TileData) => (data instanceof Uint8Array ? data : await read(data));
  return async (rect: DocumentRect) => {
    const out = new Uint8Array(rect.width * rect.height * 4);
    for (const key of tileKeys(rect)) {
      const { read: pixels, readMask } = tileSources(key, load);
      const [x, y] = key.split(',').map(Number) as [number, number];
      const origin = { x: x * TILE_SIZE, y: y * TILE_SIZE };
      const image = await composeStack(layers, TILE_SIZE * TILE_SIZE, pixels, linear, undefined, readMask, undefined, {
        origin
      });
      const tile = quantized(image);
      copyTiles(new Map([[key, tile]]), rect, (_tile, from, to) => {
        out.set(tile.subarray(from * 4, from * 4 + 4), to * 4);
      });
    }

    return out;
  };
}

/** The bytes of `source`, from its pieces. */
async function joinSource(source: PsdSource, read: (data: TileData) => Promise<Uint8Array>): Promise<Uint8Array> {
  const bytes = new Uint8Array(source.length);
  for (const [index, piece] of source.pieces.entries()) {
    const pixels = unpackTile(piece instanceof Uint8Array ? piece : await read(piece));
    bytes.set(pixels.subarray(0, source.length - index * TILE_BYTES), index * TILE_BYTES);
  }

  return bytes;
}

/** Cuts `bytes` into the pieces of a `PsdSource`, each stored by `capture`. */
async function cutSource(bytes: Uint8Array, capture: (pixels: Uint8Array) => Promise<TileData>) {
  const pieces: TileData[] = [];
  for (let start = 0; start < bytes.length; start += TILE_BYTES) {
    const piece = new Uint8Array(TILE_BYTES);
    piece.set(bytes.subarray(start, start + TILE_BYTES));
    pieces.push(await capture(packTile(piece)));
  }

  return pieces;
}

/** Whether `file` starts with the Photoshop signature. */
export async function isPsdFile(file: Blob) {
  const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return String.fromCharCode(...signature) === '8BPS';
}

/**
 * Reads a Photoshop document as a drawing: its layers and folders with their masks and blending, the canvas's top-left
 * corner at the document origin and the canvas itself as a frame, the top layer active, and a camera that fits the
 * canvas into `view`. Adjustment layers recolor what is below them; text, smart objects, shapes and fills show as
 * Photoshop last drew them. What the canvas does not show is named in each node's `psd`, and `psdSource` keeps it for
 * `writePsdFile`. `capture` stores each tile, as for `readPaintFile`. Throws `readPsdLayers`' errors for documents it
 * cannot open, and for more layers or folders than a drawing holds.
 */
export async function readPsdFile(
  file: Blob,
  view: ViewSize,
  capture: (pixels: Uint8Array) => Promise<TileData> = async (pixels) => pixels,
  allocateId: () => string = () => crypto.randomUUID()
): Promise<{
  /** The layer tree in canonical order. */
  nodes: DocumentNode[];
  layers: Layer[];
  activeId: string;
  camera: Camera;
  features: Record<string, unknown>;
  linearBlending: boolean;
  psdSource?: PsdSource;
  psdOpened: PsdOpened;
}> {
  const psd = await readPsdLayers(await file.arrayBuffer());
  const count = psd.nodes.filter(({ group }) => !group).length;
  if (count > MAX_LAYERS || psd.nodes.length - count > MAX_FOLDERS) {
    throw new Error(
      `This file has ${count} layers and ${psd.nodes.length - count} folders. A drawing holds at most ${MAX_LAYERS} and ${MAX_FOLDERS}.`
    );
  }

  const ids = psd.nodes.map(allocateId);
  const nodes: DocumentNode[] = [];
  for (const [index, source] of psd.nodes.entries()) {
    const parentId = source.parent === undefined ? undefined : ids[source.parent];
    const mask = source.mask && (await readMask(source.mask, allocateId(), capture));
    // Without the source an adjustment has no settings to show or save: it opens as an empty layer.
    const adjustment =
      source.content === 'adjustment' && psd.source && source.record !== undefined
        ? await readTable(psd.source, source.record)
        : undefined;
    const origin = psdOrigin(source, adjustment === noChange);
    const common = {
      id: ids[index]!,
      ...(parentId === undefined ? {} : { parentId }),
      name: source.name.slice(0, 200) || (source.group ? `Group ${index + 1}` : `Layer ${index + 1}`),
      visible: source.visible,
      opacity: source.opacity,
      ...(source.fill < 1 ? { fill: source.fill } : {}),
      ...(source.clipsApart ? { clipsApart: true as const } : {}),
      ...(source.alphaFills ? { alphaFills: true as const } : {}),
      ...(origin ? { psd: origin } : {}),
      ...(mask ? { mask } : {})
    };
    if (source.group) {
      nodes.push({
        ...common,
        kind: 'group',
        blend: source.blend === 'passThrough' ? 'pass-through' : paintBlend(source.blend)
      });
      continue;
    }

    const tiles = new Map<string, TileData>();
    const pixels = new Uint8ClampedArray(source.pixels.buffer, source.pixels.byteOffset, source.pixels.length);
    for (const [key, tile] of imageTiles(pixels, source.width, source.height, source.left, source.top)) {
      tiles.set(key, await capture(packTile(tile)));
    }

    // Let the codec's copy go before the next layer is cut.
    source.pixels = new Uint8Array();
    nodes.push({
      ...common,
      blend: paintBlend(source.blend),
      ...(source.transparencyLocked ? { alphaLock: true } : {}),
      ...(source.clipping ? { clipping: true } : {}),
      ...(adjustment ? { adjustment, ...(source.settings ? { adjustmentSettings: source.settings } : {}) } : {}),
      tiles
    });
  }

  const layers = nodes.filter((node): node is Layer => node.kind !== 'group');
  const { width, height, depth, mode, source } = psd;
  const zoom = Math.max(0.05, Math.min(1, (0.9 * view.width) / width, (0.9 * view.height) / height));
  return {
    nodes,
    layers,
    activeId: (layers.findLast((layer) => !layer.adjustment) ?? layers.at(-1)!).id,
    camera: { x: width / 2, y: height / 2, zoom, angle: 0, mirrored: false },
    // The canvas has no edges; a frame keeps Photoshop's, to see it and to export it again.
    features: { frames: { frames: [{ id: 'canvas', name: 'Canvas', left: 0, top: 0, width, height }] } },
    // Photoshop blends in encoded sRGB unless its color settings say otherwise, which the file does not record.
    linearBlending: false,
    psdOpened: {
      ...(depth > 8 ? { depth } : {}),
      ...(mode === 3 ? {} : { mode: colorModes[mode] ?? 'another color mode' }),
      notShown: nodes.filter(({ psd }) => psd?.effects || psd?.hidden).length,
      flattened: source ? 0 : psd.nodes.filter(({ content, effects }) => content !== 'pixels' || effects.length).length
    },
    ...(source ? { psdSource: { width, height, length: source.length, pieces: await cutSource(source, capture) } } : {})
  };
}

/** What opening a Photoshop document changed or left out, to tell the user. */
export type PsdOpened = {
  /** Bits per channel of the file when they were more than the drawing's 8. */
  depth?: number;
  /** The file's color mode when it was not RGB. */
  mode?: string;
  /** Layers and folders with effects or settings the canvas does not show; a saved PSD keeps them. */
  notShown: number;
  /** Text, adjustments and other special layers that are plain pixels now, for color modes that cannot keep them. */
  flattened: number;
};

const colorModes: Record<number, string> = {
  0: 'Bitmap',
  1: 'Grayscale',
  2: 'Indexed Color',
  4: 'CMYK',
  7: 'Multichannel',
  8: 'Duotone',
  9: 'Lab'
};

/** The mask of a node of the file as a mask of the drawing. */
async function readMask(
  source: PsdNodeMask,
  id: string,
  capture: (pixels: Uint8Array) => Promise<TileData>
): Promise<LayerMask> {
  const { left, top, width, height, pixels, outside, enabled, linked } = source;
  const tiles = new Map<string, TileData>();
  for (const key of tileKeys({ left, top, width, height })) {
    const [tx, ty] = key.split(',').map(Number) as [number, number];
    const coverage = new Uint8Array(MASK_TILE_PIXELS).fill(outside);
    for (let y = Math.max(top, ty * TILE_SIZE); y < Math.min(top + height, (ty + 1) * TILE_SIZE); y++) {
      const from = Math.max(left, tx * TILE_SIZE);
      const to = Math.min(left + width, (tx + 1) * TILE_SIZE);
      const row = (y - top) * width - left;
      coverage.set(pixels.subarray(row + from, row + to), (y - ty * TILE_SIZE) * TILE_SIZE + from - tx * TILE_SIZE);
    }

    const tile = coverageTile(coverage, outside);
    if (tile) {
      tiles.set(key, await capture(tile));
    }
  }

  return { id, outside, enabled, linked, inverted: false, tiles };
}

/** The colors of adjustment layer `record` of a source; {@link noChange} for one the codec cannot render. */
async function readTable(source: Uint8Array, record: number): Promise<ColorTable> {
  const table = await psdAdjustmentTable(source, record);
  if (!table) {
    return noChange;
  }

  return { ramp: table.ramp, ...(table.separable ? {} : { cube: { side: table.side, colors: table.cube } }) };
}

/** The table of an adjustment that leaves every color as it is. */
const noChange: ColorTable = {
  ramp: Uint8Array.from({ length: 256 * 4 }, (_, index) => (index % 4 === 3 ? 255 : index >> 2))
};

/** What a node of the file is beyond a painted layer; nothing for a file without a source to put it back from. */
function psdOrigin(node: PsdLayerNode, unknownAdjustment: boolean): PsdOrigin | undefined {
  if (node.record === undefined) {
    return undefined;
  }

  const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  const hidden = [...node.hidden.map(kebab), ...(unknownAdjustment ? ['adjustment'] : [])] as NonNullable<
    PsdOrigin['hidden']
  >;
  return {
    record: node.record,
    ...(node.content === 'pixels' ? {} : { content: kebab(node.content) as PsdOrigin['content'] }),
    ...(node.label ? { label: node.label } : {}),
    ...(node.effects.length ? { effects: node.effects } : {}),
    ...(hidden.length ? { hidden } : {})
  };
}

/** Refuses an export whose serialized layers cannot produce an exact, full-canvas Photoshop composite. */
export class PsdExportCompositeError extends Error {
  readonly name = 'PsdExportCompositeError';

  /** Preserves allocation and renderer diagnostics as the cause of failures. */
  constructor(
    readonly code: 'OpenFailed' | 'RenderFailed' | 'Approximation' | 'Dimensions' | 'AllocationFailed',
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
  }
}

/**
 * Fills `composite` with Photoshop's own composite of a flat `document`. Returns false where the codec cannot make it
 * exactly, leaving `composite` empty.
 */
async function compositeOrdinary(
  ...[document, composite, ...rest]: Parameters<typeof renderComposite>
): Promise<boolean> {
  try {
    await renderComposite(document, composite, ...rest);
    return true;
  } catch (error) {
    if (error instanceof PsdExportCompositeError && (error.code === 'RenderFailed' || error.code === 'Approximation')) {
      composite.fill(0);
      return false;
    }

    throw error;
  }
}

/**
 * Paint exports flat raster layers with pixel-local blends. Slicing every layer at the same rows preserves
 * clipping order and opacity while keeping the provisional PSD and its decoded channels out of the final write.
 * Each band borrows contiguous rows from both the layer buffers and the still-empty part of the composite.
 */
async function renderComposite(
  document: PsdDocument,
  composite: Uint8Array,
  retainedBytes: number,
  linearBlending: boolean,
  context?: PsdNewDocumentContext
): Promise<void> {
  const { width, height, layers } = document;
  for (let top = 0; top < height; top += compositeTileSize) {
    const rows = Math.min(compositeTileSize, height - top);
    const band =
      rows === height ? document : { width, height: rows, layers: layers.map((layer) => layerRows(layer, top, rows)) };
    const target = composite.subarray(top * width * 4, (top + rows) * width * 4);
    const file = await writePsd(band, target, context);
    const budget = compositeBudget(file.byteLength, retainedBytes, width);
    const opened = await openPsd(file, budget);
    if (!opened.ok) {
      throw new PsdExportCompositeError('OpenFailed', opened.error.message, { cause: opened.error });
    }

    try {
      for (let left = 0; left < width; left += compositeTileSize) {
        const rectangle = { left, top: 0, width: Math.min(compositeTileSize, width - left), height: rows };
        copyCompositeTile(opened.value, target, width, rectangle, linearBlending, budget);
      }
    } finally {
      opened.value.close();
    }
  }
}

/** Keep even empty clipping bases and hidden layers in their original context slots. */
function layerRows(layer: PsdLayer, top: number, rows: number): PsdLayer {
  const start = Math.max(top, layer.top);
  const end = Math.min(top + rows, layer.top + layer.height);
  if (end <= start) {
    return { ...layer, left: 0, top: 0, width: 0, height: 0, pixels: new Uint8Array() };
  }

  const stride = layer.width * 4;
  const pixels = layer.pixels.subarray((start - layer.top) * stride, (end - layer.top) * stride);
  return { ...layer, top: start - top, height: end - start, pixels };
}

/** Allocates straight RGBA storage, refusing sizes the WASM32 writer cannot address. */
function allocatePixels(canvas: DocumentRect): Uint8Array {
  const bytes = canvas.width * canvas.height * 4;
  try {
    if (!Number.isSafeInteger(bytes) || bytes > 0x7fffffff) {
      throw new RangeError('The straight RGBA buffer exceeds the WASM32 writer limit of 2 GiB.');
    }

    return new Uint8Array(bytes);
  } catch (cause) {
    throw new PsdExportCompositeError('AllocationFailed', 'Cannot allocate PSD export pixels.', { cause });
  }
}

/**
 * Admits compressed source storage plus caller-owned canvas/layers and bounded tile scratch. Opening counts both
 * input copies; four file lengths also cover the parsed channels and render-time host input. Scratch follows the
 * viewer's conservative accounting for a flat RGB8 stack: eight work canvases at 128 bytes per pixel,
 * 16 bytes per output pixel and a full-width channel row at 64 bytes per pixel. Export writes raster layers
 * without groups, masks or effects, so no full-support dependencies or group canvases are needed.
 * 512² tiles keep even this estimate below the previous 1024² scratch allowance, without raising limits.
 * Admission stays within WASM32's 4 GiB address space. Larger source documents still fail with the viewer's typed
 * budget/allocation cause rather than disabling limits.
 */
function compositeBudget(sourceBytes: number, retainedBytes: number, width: number): PsdBudgetOptions {
  const scratchBytes = compositeTileSize ** 2 * (128 * 8 + 16) + width * 64 + 196_608;
  return {
    allocationBytes: Math.max(128 * 1024 * 1024, sourceBytes),
    liveBytes: Math.min(0xffffffff, retainedBytes + sourceBytes * 4 + scratchBytes),
    retainedBytes
  };
}

/** Copies one exact straight-RGBA region; the region API frees its WASM scratch before returning owned pixels. */
function copyCompositeTile(
  document: PsdViewerDocument,
  composite: Uint8Array,
  canvasWidth: number,
  rectangle: DocumentRect,
  linearBlending: boolean,
  budget: PsdBudgetOptions
): void {
  const rendered = document.renderRegion(rectangle, {
    linearBlending,
    approximate: false,
    textGamma: 1.45,
    vectorPaths: false,
    typeLayers: false,
    smartObjects: null,
    maxWorkPixels: compositeTileSize * compositeTileSize,
    budget
  });
  if (!rendered.ok) {
    throw new PsdExportCompositeError('RenderFailed', rendered.error.message, { cause: rendered.error });
  }

  const tile = rendered.value;
  if (tile.approximations.length || !tile.exactToLayerRender || tile.source !== 'layers') {
    throw new PsdExportCompositeError('Approximation', tile.approximations.join('; ') || 'The PSD tile is not exact.');
  }

  if (
    tile.left !== rectangle.left ||
    tile.top !== rectangle.top ||
    tile.width !== rectangle.width ||
    tile.height !== rectangle.height ||
    tile.step !== 1 ||
    tile.pixels.length !== tile.width * tile.height * 4
  ) {
    throw new PsdExportCompositeError('Dimensions', 'The PSD composite tile does not match the requested rectangle.');
  }

  for (let y = 0; y < tile.height; y++) {
    composite.set(
      tile.pixels.subarray(y * tile.width * 4, (y + 1) * tile.width * 4),
      ((tile.top + y) * canvasWidth + tile.left) * 4
    );
  }
}

/** Bounds render scratch independently of the canvas area. */
const compositeTileSize = 512;

/** The codec names the modes as Paint does, in camel case. */
function psdBlend(blend: BlendMode): PsdBlend {
  return blend.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase()) as PsdBlend;
}

/** The mode of `blend`; Pass Through, which belongs to groups, and names the codec may add read as Normal. */
function paintBlend(blend: string): BlendMode {
  const mode = blend.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`) as BlendMode;
  return blendModes.includes(mode) ? mode : 'normal';
}

/** The smallest rectangle around the pixels with alpha in premultiplied tiles keyed `"x,y"`. */
function alphaBounds(tiles: Map<string, Uint8Array>): DocumentRect | undefined {
  return tileBounds(tiles, (tile, index) => tile[index * 4 + 3] !== 0);
}

/** The smallest rectangle around the pixels of `tiles`, keyed `"x,y"`, that `counts` accepts by tile and index. */
function tileBounds(
  tiles: Map<string, Uint8Array>,
  counts: (tile: Uint8Array, index: number) => boolean
): DocumentRect | undefined {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const [key, tile] of tiles) {
    const [tx, ty] = key.split(',').map(Number) as [number, number];
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        if (counts(tile, y * TILE_SIZE + x)) {
          left = Math.min(left, tx * TILE_SIZE + x);
          right = Math.max(right, tx * TILE_SIZE + x + 1);
          top = Math.min(top, ty * TILE_SIZE + y);
          bottom = Math.max(bottom, ty * TILE_SIZE + y + 1);
        }
      }
    }
  }

  return left < right ? { left, top, width: right - left, height: bottom - top } : undefined;
}

function unionBounds(union: DocumentRect | undefined, rect: DocumentRect | undefined): DocumentRect | undefined {
  if (!rect || !union) {
    return rect ?? union;
  }

  const left = Math.min(union.left, rect.left);
  const top = Math.min(union.top, rect.top);
  const right = Math.max(union.left + union.width, rect.left + rect.width);
  const bottom = Math.max(union.top + union.height, rect.top + rect.height);
  return { left, top, width: right - left, height: bottom - top };
}

function intersect(rect: DocumentRect | undefined, canvas: DocumentRect): DocumentRect | undefined {
  if (!rect) {
    return undefined;
  }

  const left = Math.max(rect.left, canvas.left),
    top = Math.max(rect.top, canvas.top);
  const right = Math.min(rect.left + rect.width, canvas.left + canvas.width);
  const bottom = Math.min(rect.top + rect.height, canvas.top + canvas.height);
  return left < right && top < bottom ? { left, top, width: right - left, height: bottom - top } : undefined;
}

/** Copies `rect` out of premultiplied tiles as straight RGBA, as PSD channels store it. */
function straightPixels(tiles: Map<string, Uint8Array>, rect: DocumentRect): Uint8Array {
  const out = allocatePixels(rect);
  copyTiles(tiles, rect, (tile, from, to) => straighten(tile, from * 4, out, to * 4));
  return out;
}

/** Calls `copy` for every pixel of `rect` that `tiles` have, with its tile and its index there and in `rect`. */
function copyTiles(
  tiles: ReadonlyMap<string, Uint8Array>,
  rect: DocumentRect,
  copy: (tile: Uint8Array, from: number, to: number) => void
) {
  for (const key of tileKeys(rect)) {
    const tile = tiles.get(key);
    if (!tile) {
      continue;
    }

    const [tx, ty] = key.split(',').map(Number) as [number, number];
    const right = Math.min(rect.left + rect.width, (tx + 1) * TILE_SIZE);
    const bottom = Math.min(rect.top + rect.height, (ty + 1) * TILE_SIZE);
    for (let y = Math.max(rect.top, ty * TILE_SIZE); y < bottom; y++) {
      for (let x = Math.max(rect.left, tx * TILE_SIZE); x < right; x++) {
        copy(tile, (y - ty * TILE_SIZE) * TILE_SIZE + x - tx * TILE_SIZE, (y - rect.top) * rect.width + x - rect.left);
      }
    }
  }
}

/** The keys of the document tiles that `rect` touches. */
function* tileKeys(rect: DocumentRect): Generator<string> {
  for (let ty = Math.floor(rect.top / TILE_SIZE); ty * TILE_SIZE < rect.top + rect.height; ty++) {
    for (let tx = Math.floor(rect.left / TILE_SIZE); tx * TILE_SIZE < rect.left + rect.width; tx++) {
      yield `${tx},${ty}`;
    }
  }
}

/** Writes the premultiplied pixel at `from` of `source` as a straight one at `to` of `out`, which starts out zero. */
function straighten(source: Uint8Array, from: number, out: Uint8Array, to: number) {
  const alpha = source[from + 3]!;
  if (!alpha) {
    return;
  }

  for (let channel = 0; channel < 3; channel++) {
    out[to + channel] = Math.min(255, Math.round((source[from + channel]! * 255) / alpha));
  }

  out[to + 3] = alpha;
}
