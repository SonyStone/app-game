import { adjustmentTable, type AdjustmentSettings } from './adjustments';
import { TILE_SIZE } from './brush';
import type { ColorTable } from './colorTable';
import type {
  PixelProvenance,
  PixelProvenanceLayer,
  PixelRepro,
  PixelReproLayer,
  PixelTransient,
  Rgba8
} from './debugProtocol';
import type { BlendMode, DocumentNode, Layer, LayerGroup } from './document';
import { effectiveCoverage, maskCoverageAt, newMask, type LayerMask } from './layerMask';
import { composeStack, quantized, type HalfRounding, type StackEvent } from './layerStack';
import { clipBases, shownLayers, type EffectCoverage } from './layerTree';
import { fromBase64, toBase64 } from './storage';
import { leafHash } from './tileHash';
import { pixelAt, type TileData } from './tilePixels';

/** What {@link inspectPixel} reads of the document; the committed state between edits. */
export type PixelInspection = {
  nodes: readonly DocumentNode[];
  /** Where the effects of nodes paint; effects without coverage are left out, as on the screen. */
  effectCoverage?: EffectCoverage;
  linearBlending: boolean;
  /** How the device the document renders on rounds its 16-bit float composition levels. */
  halfRounding: HalfRounding;
  /** True when `halfRounding` is a guess because the device could not be measured; see {@link deviceHalfRounding}. */
  halfRoundingAssumed?: boolean;
  revision: number;
  documentHash: string;
  transient: PixelTransient | null;
};

/**
 * Explains the composite at document pixel `point`: reads what every node stores there and composites the stack on the
 * CPU with `composeStack`, the compositor every CPU composite shares, storing intermediates as the screen does
 * (`gpuStorage`) so `finalRgba` is the byte the renderer composes, up to the GPU's own float arithmetic, which may land
 * a level apart (see `PixelProvenance.finalRgba`). Throws for a point that is not an integer (see
 * {@link checkPixelPoint}); one beyond the safe integer range is out of bounds, not an error. `read` loads a tile
 * version from storage.
 */
export async function inspectPixel(
  {
    nodes,
    effectCoverage = new Map(),
    linearBlending,
    halfRounding,
    halfRoundingAssumed = false,
    revision,
    documentHash,
    transient
  }: PixelInspection,
  point: { x: number; y: number },
  read: (tile: TileData) => Promise<Uint8Array>
): Promise<PixelProvenance> {
  checkPixelPoint(point);
  const inBounds = Number.isSafeInteger(point.x) && Number.isSafeInteger(point.y);
  const tile = tileAt(point.x, point.y);
  const { slices, hashes } = inBounds ? await readNodes(nodes, effectCoverage, tile, read) : { slices: [], hashes: [] };
  const tables = new Map(nodes.flatMap((node) => (node.kind !== 'group' && node.adjustment ? [[node.id, node.adjustment]] : [])));
  const { composite, steps } = await composeSlices(slices, tables, linearBlending, halfRounding, point);
  const clips = clipBases(nodes);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  /** Whether `node` and every folder around it are visible. */
  const shows = (node: DocumentNode | undefined): boolean => !node || (node.visible && shows(byId.get(node.parentId!)));
  const finalRgba = rgba8(composite);
  const layers = nodes.flatMap((node, index): PixelProvenanceLayer[] => {
    const slice = slices[index];
    return slice
      ? [layerProvenance(node, slice, steps.get(node.id)!, clips.get(node.id), shows(node), hashes[index]!)]
      : [];
  });
  return {
    revision,
    documentHash,
    point: { x: point.x, y: point.y },
    inBounds,
    tile,
    layers,
    transient,
    finalRgba,
    repro: {
      format: 'paint-pixel-repro',
      version: 1,
      document: { extent: 'unbounded', tileSize: TILE_SIZE, linearBlending, halfRounding, halfRoundingAssumed },
      point: { x: point.x, y: point.y },
      tile,
      layers: slices,
      finalRgba
    }
  };
}

/**
 * Throws unless `point` has integer coordinates; one beyond the safe integer range is out of bounds for
 * {@link inspectPixel}, not an error. Callers check before doing any work for the probe.
 */
export function checkPixelPoint(point: { x: number; y: number }) {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isInteger(point.x) || !Number.isInteger(point.y)) {
    throw new Error('A pixel needs integer document coordinates.');
  }
}

/**
 * How the device rounds 16-bit float writes, for {@link PixelInspection.halfRounding}: what `measure` reports, or
 * `nearest-even` marked as assumed when there is nothing to measure (no renderer, or a lost device) or the measurement
 * fails, so a probe of the committed document never depends on the GPU being alive.
 */
export async function deviceHalfRounding(
  measure: (() => Promise<HalfRounding> | undefined) | undefined
): Promise<{ halfRounding: HalfRounding; halfRoundingAssumed: boolean }> {
  try {
    const measured = await measure?.();
    if (measured) {
      return { halfRounding: measured, halfRoundingAssumed: false };
    }
  } catch {
    // The device died or could not run the measurement: fall through to the assumption.
  }

  return { halfRounding: 'nearest-even', halfRoundingAssumed: true };
}

/**
 * Composites a {@link PixelRepro} again, with the same compositor, and returns the pixel it gives: `finalRgba` of the
 * probe that made it. Shows what a bug report's stack does without the document it came from.
 */
export async function replayPixelRepro(repro: PixelRepro): Promise<Rgba8> {
  const tables = new Map<string, ColorTable>();
  for (const { id, adjustment } of repro.layers) {
    if (adjustment) {
      tables.set(id, await adjustmentOf(adjustment));
    }
  }

  return rgba8(
    (await composeSlices(
      repro.layers,
      tables,
      repro.document.linearBlending,
      repro.document.halfRounding ?? 'nearest-even',
      repro.point
    ))
      .composite
  );
}

/** A node's tile coordinates for the pixel and its offset in the tile. */
function tileAt(x: number, y: number) {
  const tx = Math.floor(x / TILE_SIZE);
  const ty = Math.floor(y / TILE_SIZE);
  return { tx, ty, lx: x - tx * TILE_SIZE, ly: y - ty * TILE_SIZE };
}

/** What a node's tiles at the pixel hash to, as `getLayerTileHashes` reports them; null for an implicit tile. */
type NodeHashes = { tile: string | null; mask: string | null };

/**
 * What each node stores at the pixel and what its tiles hash to; a node with no tile there reads as transparent or as
 * its mask's outside. Reads each plane's tile once and takes the pixel out of it without expanding the tile.
 */
async function readNodes(
  nodes: readonly DocumentNode[],
  effectCoverage: EffectCoverage,
  { tx, ty, lx, ly }: PixelProvenance['tile'],
  read: (tile: TileData) => Promise<Uint8Array>
) {
  const key = `${tx},${ty}`;
  const offset = ly * TILE_SIZE + lx;
  const slices: PixelReproLayer[] = [];
  const hashes: NodeHashes[] = [];
  for (const node of nodes) {
    const data = node.kind === 'group' ? undefined : node.tiles.get(key);
    const bytes = data && (await read(data));
    // A reader may reuse one buffer for every tile: take what is needed from these bytes before reading the next.
    const rgba = node.kind === 'group' ? null : bytes ? (pixelAt(bytes, offset) as Rgba8) : ([0, 0, 0, 0] as Rgba8);
    const tileHash = data && bytes ? leafHash(data, bytes) : null;
    const maskData = node.mask?.tiles.get(key);
    const maskBytes = maskData && (await read(maskData));
    const masks = effectCoverage.get(node.id);
    const effects = masks && node.effects?.map((effect, index) => {
      const { tiles, outside } = masks[index]!;
      return { effect, coverage: maskCoverageAt(tiles.get(key), outside, offset) };
    });
    slices.push({
      id: node.id,
      parentId: node.parentId ?? null,
      kind: node.kind === 'group' ? 'group' : 'raster',
      name: node.name,
      visible: node.visible,
      opacity: node.opacity,
      blendMode: node.blend,
      ...((node.fill ?? 1) === 1 ? {} : { fill: node.fill }),
      ...(node.clipsApart ? { clipsApart: true as const } : {}),
      clipping: !!node.clipping,
      alphaLock: node.kind !== 'group' && !!node.alphaLock,
      rgba,
      hasTile: !!bytes,
      mask: node.mask
        ? {
            id: node.mask.id,
            enabled: node.mask.enabled,
            linked: node.mask.linked,
            inverted: node.mask.inverted,
            outside: node.mask.outside,
            coverage: maskCoverageAt(maskBytes, node.mask.outside, offset)
          }
        : null,
      ...(effects ? { effects } : {}),
      ...(node.kind !== 'group' && node.alphaFills ? { alphaFills: true as const } : {}),
      ...(node.kind !== 'group' && node.adjustment ? { adjustment: adjustmentSlice(node.adjustment, node.adjustmentSettings) } : {})
    });
    hashes.push({
      tile: tileHash,
      mask: node.mask && maskData && maskBytes ? leafHash(maskData, maskBytes, node.mask.outside) : null
    });
  }

  return { slices, hashes };
}

/** The result of one node's step, as `composeStack` traced it; absent for a node the compositor never visited. */
type Step = { effective: Float32Array; image: Float32Array; drawn: boolean };

/**
 * Composites the one-pixel stack `slices` and records each node's step. Rebuilds the nodes without tiles and serves the
 * stored values from the slices, so a probe and a replay run the same code on the same facts.
 */
async function composeSlices(
  slices: readonly PixelReproLayer[],
  /** The tables of the adjustment layers among them, by ID. */
  tables: ReadonlyMap<string, ColorTable>,
  linear: boolean,
  halfRounding: HalfRounding,
  origin: { x: number; y: number }
) {
  const nodes = slices.map((slice) => sliceNode(slice, tables.get(slice.id)));
  const values = new Map(slices.map((slice) => [slice.id, slice]));
  const coverage = new Map(slices.flatMap(({ mask }) => (mask ? [[mask.id, mask.coverage] as const] : [])));
  const effectCoverage = new Map(
    slices.flatMap(({ id, effects }) =>
      effects ? [[id, effects.map(({ coverage: value }, index) => effectMask(`${id}:effect-${index}`, value))] as const] : []
    )
  );
  for (const mask of [...effectCoverage.values()].flat()) {
    coverage.set(mask.id, mask.outside);
  }

  const events: StackEvent[] = [];
  const composite = await composeStack(
    shownLayers(nodes, effectCoverage),
    1,
    (layer) => {
      const slice = values.get(layer.id)!;
      return slice.hasTile ? Uint8Array.from(slice.rgba!) : undefined;
    },
    linear,
    undefined,
    (mask) => Uint8Array.of(coverage.get(mask.id)!),
    (event) => events.push(event),
    { gpuStorage: { halfRounding }, origin, width: 1 }
  );
  return { composite, steps: levelSteps(nodes, events) };
}

/** What a repro keeps of an adjustment, small enough to print where its settings say it all. */
function adjustmentSlice(table: ColorTable, settings?: AdjustmentSettings): NonNullable<PixelReproLayer['adjustment']> {
  return settings
    ? { settings }
    : {
        ramp: toBase64(table.ramp),
        ...(table.cube ? { cube: { side: table.cube.side, colors: toBase64(table.cube.colors) } } : {})
      };
}

/** The table {@link adjustmentSlice} was made of. */
async function adjustmentOf(slice: NonNullable<PixelReproLayer['adjustment']>): Promise<ColorTable> {
  return 'settings' in slice
    ? adjustmentTable(slice.settings)
    : {
        ramp: fromBase64(slice.ramp),
        ...(slice.cube ? { cube: { side: slice.cube.side, colors: fromBase64(slice.cube.colors) } } : {})
      };
}

/** The coverage of an effect, `coverage` everywhere. */
function effectMask(id: string, coverage: number): LayerMask {
  return { ...newMask(id), outside: coverage };
}

/** A node of the stack with no tiles; its mask is looked up by id. */
function sliceNode(slice: PixelReproLayer, adjustment?: ColorTable): DocumentNode {
  const mask: LayerMask | undefined = slice.mask
    ? { ...slice.mask, tiles: new Map() }
    : undefined;
  const common = {
    id: slice.id,
    name: slice.name,
    visible: slice.visible,
    opacity: slice.opacity,
    ...(slice.parentId === null ? {} : { parentId: slice.parentId }),
    ...(slice.fill === undefined ? {} : { fill: slice.fill }),
    ...(slice.clipsApart ? { clipsApart: true as const } : {}),
    ...(slice.clipping ? { clipping: true } : {}),
    ...(slice.effects ? { effects: slice.effects.map(({ effect }) => effect) } : {}),
    ...(mask ? { mask } : {})
  };
  if (slice.kind === 'group') {
    return { ...common, kind: 'group', blend: slice.blendMode } satisfies LayerGroup;
  }

  return {
    ...common,
    blend: slice.blendMode as BlendMode,
    ...(slice.alphaLock ? { alphaLock: true } : {}),
    ...(slice.alphaFills ? { alphaFills: true as const } : {}),
    ...(adjustment ? { adjustment } : {}),
    tiles: new Map()
  } satisfies Layer;
}

/**
 * Each node's step, in the order of `nodes`. A node the compositor did not visit shows the level it sits in as the
 * compositor had left it, and adds nothing: the level of a folder that composites on its own, or the root.
 */
function levelSteps(nodes: readonly DocumentNode[], events: readonly StackEvent[]): Map<string, Step> {
  const zero = new Float32Array(4);
  const byNode = new Map<string, Exclude<StackEvent, { type: 'enter' }>>();
  const entries = new Map<string, Float32Array>();
  /** The level a clipping base and its clipped layers left behind, by the last of them that drew. */
  const runEnds = new Map<string, Float32Array>();
  let previous = '';
  for (const event of events) {
    if (event.type === 'group' && event.group.clipRun) {
      runEnds.set(previous, event.image);
      continue;
    }

    if (event.type !== 'enter') {
      previous = event.type === 'layer' ? event.layer.id : event.group.id;
    }

    if (event.type === 'enter') {
      entries.set(event.group.id, event.image);
    } else {
      byNode.set(event.type === 'layer' ? event.layer.id : event.group.id, event);
    }
  }

  const parents = new Map(nodes.map((node) => [node.id, node.parentId]));
  /** The nearest folder around `parentId`, itself included, that composited on its own level. */
  const levelOf = (parentId: string | undefined): string | undefined => {
    for (let id = parentId; id !== undefined; id = parents.get(id)) {
      if (entries.has(id)) {
        return id;
      }
    }

    return undefined;
  };
  const running = new Map<string | undefined, Float32Array>();
  const current = (level: string | undefined): Float32Array => {
    return running.get(level) ?? (level === undefined ? zero : entries.get(level)!);
  };
  /** Folders with a drawn node inside, which is how a Pass Through folder, with no step of its own, draws. */
  const filled = new Set<string>();
  const steps = new Map<string, Step>();
  for (const node of nodes) {
    const event = byNode.get(node.id);
    const level = levelOf(node.parentId);
    if (event) {
      // A folder's own level ended before its step; what it left behind is the level around the folder.
      running.set(level, event.image);
    }

    const drawn = event ? event.type === 'layer' || event.drew : filled.has(node.id);
    if (drawn && node.parentId !== undefined) {
      filled.add(node.parentId);
    }

    if (runEnds.has(node.id)) {
      running.set(level, runEnds.get(node.id)!);
    }

    steps.set(node.id, { effective: event?.effective ?? zero, image: event?.image ?? current(level), drawn });
  }

  return steps;
}

function layerProvenance(
  node: DocumentNode,
  slice: PixelReproLayer,
  step: Step,
  base: DocumentNode | undefined,
  shown: boolean,
  hashes: NodeHashes
): PixelProvenanceLayer {
  return {
    layerId: node.id,
    parentId: node.parentId ?? null,
    name: node.name,
    kind: slice.kind,
    visible: node.visible,
    shown,
    opacity: node.opacity,
    blendMode: node.blend,
    alphaLock: slice.alphaLock,
    clippingBaseId: node.clipping && base ? base.id : null,
    tileHash: hashes.tile,
    rawRgba: slice.rgba && [...slice.rgba],
    maskId: slice.mask?.id ?? null,
    maskTileHash: hashes.mask,
    maskAlpha: slice.mask?.enabled ? effectiveCoverage(slice.mask.coverage, slice.mask.inverted) : null,
    effectiveRgba: rgba8(step.effective),
    compositedRgba: rgba8(step.image),
    drawn: step.drawn
  };
}

/** The first pixel of premultiplied 0–1 `image` as the renderer's 8-bit composed image stores it. */
function rgba8(image: Float32Array): Rgba8 {
  return [...quantized(image.subarray(0, 4))] as Rgba8;
}
