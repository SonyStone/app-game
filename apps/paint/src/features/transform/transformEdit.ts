import { attempt } from '@app-game/paint-core/asyncResult';
import { TILE_SIZE } from '@app-game/paint-core/brush';
import type { Point } from '@app-game/paint-core/camera';
import {
  defineDocumentEdit,
  editedLayer,
  type DocumentEditContext,
  type DocumentEditResult
} from '@app-game/paint-core/composition/documentEdit';
import { MAX_DOCUMENT_BYTES, type RasterInfo, type TileChange } from '@app-game/paint-core/document';
import { captureSelection, editSelection } from '@app-game/paint-core/selection';
import {
  invertSelection,
  isSelected,
  tileCoverage,
  translateSelection,
  type SelectionMask
} from '@app-game/paint-core/selectionMask';
import {
  TILE_BYTES,
  packTile,
  packTileCopy,
  tileCoordinates,
  tileHasAlpha,
  unpackTile,
  type TileData
} from '@app-game/paint-core/tilePixels';
import { z } from 'zod';
import { invertProjective, type Projective } from './projective';
import { placeRaster } from './transformPlacement';
import { tileDecoder, transformRaster, workYield, type TransformRaster } from './transformRaster';
import { maxWarpCells, warpNumbers, type Warp } from './warp';

/**
 * The engine half of the transform: moves, scales, rotates, flips, distorts in perspective and warps the pixels of the
 * selection, taken in proportion to its coverage, or of the whole active layer without one, as one undo step. The
 * selection moves with its pixels. `begin` captures the pixels, lifts them off the layer as floating pixels that the
 * renderer draws each frame, and replies with their bounds. Updates may prepare transformed tiles while the handles
 * are idle. Only `end` applies them to the document, and `cancel` discards the work. The result
 * `stamp` applies the pixels where they are and goes on with a copy of them: what was lifted stays in its layer, and
 * each later placement, stamped or ended, becomes a new layer above. Every copy is resampled from the lifted pixels, so
 * that stamping again and again loses nothing, and every stamp is an undo step of its own.
 *
 * The result is resampled bicubically in premultiplied color, or takes the nearest pixel for pixel art. Runs in the engine's realm.
 *
 * It does not move masks yet: it refuses while a mask is the paint target (see `editedLayer`) and on a layer whose mask
 * is linked to its pixels, which would be left behind.
 */
export const transformEdit = defineDocumentEdit({
  id: 'transform',
  modal: 'transform',
  parse: (input: unknown) => transformCommandSchema.parse(input),
  async run(context, command) {
    const session = context.state.get() as TransformSession | undefined;
    if (command.phase === 'begin') {
      const started = await begin(context);
      context.state.set(started);
      const { layerId, bounds, tiles } = started;
      context.floating.show({ layerId, bounds, tiles, matrix: identity, interpolation: started.interpolation });
      return { changes: [], reply: { bounds } };
    }

    if (!session) {
      throw new Error('Start a transform first.');
    }

    if (command.phase === 'update') {
      if (!invertProjective(command.matrix)) {
        throw new Error('The transform is too thin to draw.');
      }

      session.preparation?.cancel();
      session.preparation = undefined;
      session.matrix = command.matrix;
      session.warp = command.warp;
      session.interpolation = command.interpolation;
      const current = context.floating.move(
        command.matrix,
        command.interpolation,
        command.warp && warpNumbers(command.warp)
      );
      if (current && !unchanged(session)) {
        session.preparation = prepareTransform(context, { ...session }, current);
      }
      return { changes: [] };
    }

    if (command.phase === 'stamp') {
      // The selection moves with the pixels only as the transform ends: it still says what was lifted.
      const { selection: _selection, ...placed }: DocumentEditResult = unchanged(session)
        ? { changes: [] }
        : await place(context, session);
      session.preparation?.cancel();
      const next: TransformSession = {
        ...session,
        layerId: placed.layer?.id ?? session.layerId,
        stamped: { matrix: session.matrix, warp: session.warp },
        preparation: undefined
      };
      context.state.set(next);
      const { layerId, bounds, tiles, matrix, warp, interpolation } = next;
      context.floating.show({
        layerId, bounds, tiles, matrix, interpolation, copy: true, ...(warp && { warp: warpNumbers(warp) })
      });
      return placed;
    }

    context.state.set(undefined);
    if (command.phase === 'cancel') {
      session.preparation?.cancel();
      await context.floating.clear();
      return { changes: [] };
    }

    await context.floating.clear();
    if (unchanged(session)) {
      return { changes: [], noopReason: 'The transform did not move any pixels.' };
    }

    return place(context, session);
  }
});

/** A transform command; see {@link transformEdit}. */
export type TransformCommand = z.infer<typeof transformCommandSchema>;

/** Bounds of the transformed pixels in document pixels, right and bottom exclusive. */
export type TransformBounds = { left: number; top: number; right: number; bottom: number };

const point = z.object({ x: z.number().finite(), y: z.number().finite() });
const transformCommandSchema = z.discriminatedUnion('phase', [
  /** Captures the pixels of the selection, or of the whole active layer without one. */
  z.object({ phase: z.literal('begin') }),
  z.object({
    phase: z.literal('update'),
    /** `smooth` resamples bicubically; `pixels` takes the nearest pixel, keeping hard edges for pixel art. */
    interpolation: z.enum(['smooth', 'pixels']).default('smooth'),
    /** Where the pixels go, as a projective transform of document points; see `Projective`. */
    matrix: z.tuple([
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number(),
      z.number()
    ]),
    /** A warp that bends the pixels instead of `matrix`; see `Warp`. */
    warp: z
      .array(point)
      .refine((points) => warpLengths.includes(points.length), 'A warp has (3n + 1)² control points for n = 1 to 4.')
      .optional()
  }),
  /** Applies the pixels where they are and goes on with a copy of them; see {@link transformEdit}. */
  z.object({ phase: z.literal('stamp') }),
  z.object({ phase: z.literal('end') }),
  z.object({ phase: z.literal('cancel') })
]);

/** Numbers of control points of the warps with 1 to {@link maxWarpCells} patches per side. */
const warpLengths = Array.from({ length: maxWarpCells }, (_, index) => (3 * (index + 1) + 1) ** 2);

/** What a transform started from. */
type TransformSession = TransformRaster & {
  /** The layer the pixels show in: their own, or once they are a copy the last layer a copy was stamped to. */
  layerId: string;
  /** What a copy's layer takes from the layer the pixels come from. */
  copyInfo: Omit<RasterInfo, 'id'>;
  /** The placement last stamped, which leaves the pixels being a copy; absent while they are the layer's own. */
  stamped?: Pick<TransformSession, 'matrix' | 'warp'>;
  /** The layer's tiles when the transform began; the source of every change's `before`. */
  original: ReadonlyMap<string, TileData>;
  /** The latest transform and resampling, which `end` draws into the layer; a warp replaces the matrix. */
  matrix: Projective;
  warp?: Warp;
  interpolation: 'smooth' | 'pixels';
  /** The selection whose pixels are transformed; the whole layer's without it. */
  selection?: SelectionMask;
  preparation?: ReturnType<typeof prepareTransform>;
};

/** Captures the pixels of the selection, or the whole active layer, and their bounds. */
async function begin(context: DocumentEditContext): Promise<TransformSession> {
  const layer = editedLayer(context);
  if (layer.adjustment) {
    throw new Error('An adjustment has no pixels to move. Choose the layer it recolors.');
  }

  if (!layer.visible) {
    throw new Error('Show the active layer before transforming it.');
  }

  // A linked mask moves with its pixels, and the transform cannot move a mask yet: it refuses rather than leave the
  // mask behind.
  if (layer.mask?.linked) {
    throw new Error(
      'This layer’s mask is linked to its pixels and cannot move yet. Unlink the mask to move the pixels.'
    );
  }

  const selection = isSelected(context.selection) ? context.selection : undefined;
  const source =
    selection && selection.tiles.size
      ? (await captureSelection(layer, selection, { read: context.readTile, write: async (pixels) => pixels })).tiles
      : layer.tiles;
  const tiles = new Map<string, Uint8Array>();
  const pause = workYield();
  for (const [key, data] of source) {
    tiles.set(key, data instanceof Uint8Array ? data : packTile(await context.readTile(data)));
    await pause();
  }

  const raster = await transformRaster(tiles, 4);
  if (!raster) {
    throw new Error(selection ? 'The selection contains no pixels on the active layer.' : 'The active layer is empty.');
  }

  return {
    layerId: layer.id,
    copyInfo: {
      name: `${layer.name} copy`,
      visible: true,
      opacity: layer.opacity,
      blend: layer.blend,
      ...(layer.fill !== undefined && { fill: layer.fill }),
      ...(layer.clipping && { clipping: true }),
      ...(layer.clipsApart && { clipsApart: true }),
      ...(layer.alphaFills && { alphaFills: true }),
      ...(layer.effects && { effects: layer.effects })
    },
    original: new Map(layer.tiles),
    ...raster,
    matrix: identity,
    interpolation: 'smooth',
    ...(selection ? { selection } : {})
  };
}

/** Whether the pixels lie where they were lifted, or a copy where it was last stamped. */
function unchanged({ matrix, warp, stamped }: TransformSession) {
  return warp === stamped?.warp && matrix.every((value, index) => value === (stamped?.matrix ?? identity)[index]);
}

/**
 * The pixels where they are now, as changes of their own layer, or for a copy those of a new layer above, which takes
 * the prepared result if it is still current.
 */
async function place(context: DocumentEditContext, session: TransformSession): Promise<DocumentEditResult> {
  const layer = sourceLayer(context, session);
  const placed: DocumentEditResult =
    (await session.preparation?.take(context.revision)) ?? (await materialize(context, layer, session));
  if (!session.stamped || !placed.changes.length) {
    return placed;
  }

  const id = context.allocateId!();
  return {
    ...placed,
    changes: placed.changes.map((change) => ({ ...change, layerId: id })),
    layer: { id, ...session.copyInfo }
  };
}

function sourceLayer(context: DocumentEditContext, session: TransformSession) {
  const layer = context.layers.find((candidate) => candidate.id === session.layerId);
  if (!layer) {
    throw new Error('The transformed layer was deleted.');
  }
  return layer;
}

/** Only a whole-pixel move can bypass the resampling pass without changing the result. */
function integerOffset({ matrix, warp }: TransformSession): Point | undefined {
  const [a, b, x, d, e, y, g, h, i] = matrix;
  if (
    !warp &&
    a === 1 &&
    !b &&
    !d &&
    e === 1 &&
    !g &&
    !h &&
    i === 1 &&
    Number.isSafeInteger(x) &&
    Number.isSafeInteger(y)
  ) {
    return { x, y };
  }
}

/**
 * Re-key immutable versions for a whole layer moved by full tiles. A selected portion uses cut/paste so it
 * composites feathered edges over the remaining pixels without interpolation.
 */
async function translated(
  context: DocumentEditContext,
  current: ReturnType<typeof sourceLayer>,
  session: TransformSession,
  offset: Point,
  check?: () => void
): Promise<TileChange[]> {
  const { layerId, tiles, original, selection } = session;
  const { left, top, right, bottom } = session.bounds;
  if (![left + offset.x, right + offset.x, top + offset.y, bottom + offset.y].every(Number.isSafeInteger)) {
    throw new Error('The pixels cannot move that far.');
  }

  if (!selection?.tiles.size && offset.x % TILE_SIZE === 0 && offset.y % TILE_SIZE === 0) {
    const destination = new Map<string, TileData>();
    for (const key of tiles.keys()) {
      const [tx, ty] = tileCoordinates(key);
      destination.set(`${tx + offset.x / TILE_SIZE},${ty + offset.y / TILE_SIZE}`, original.get(key)!);
    }

    return Array.from(new Set([...tiles.keys(), ...destination.keys()]), (key) => ({
      layerId,
      key,
      before: original.get(key),
      after: destination.get(key)
    }));
  }

  if (!selection?.tiles.size) {
    return translateLayer(session, offset, check);
  }

  const layer = { ...current, tiles: new Map(original) };
  const retain = resultBudget(session.original);
  return editSelection({
    selection: { mask: selection, tiles },
    source: layer,
    destination: layer,
    offset,
    storage: {
      read(data) {
        check?.();
        return context.readTile(data);
      },
      write: async (pixels) => retain(pixels)
    }
  });
}

/** A whole layer has no background left to composite. Move contiguous byte ranges, including overlapping moves. */
async function translateLayer(session: TransformSession, offset: Point, check?: () => void) {
  const { tiles, original, layerId } = session;
  const keys = new Set<string>(tiles.keys());
  for (const area of session.areas) {
    for (let y = Math.floor((area.top + offset.y) / TILE_SIZE); y * TILE_SIZE < area.bottom + offset.y; y++) {
      for (let x = Math.floor((area.left + offset.x) / TILE_SIZE); x * TILE_SIZE < area.right + offset.x; x++) {
        keys.add(`${x},${y}`);
      }
    }
  }

  const changes: TileChange[] = [];
  const decode = tileDecoder();
  const retain = resultBudget(session.original);
  const pause = workYield(check);
  const result = new Uint8Array(TILE_BYTES);
  for (const key of keys) {
    const [tx, ty] = tileCoordinates(key);
    const left = tx * TILE_SIZE - offset.x,
      top = ty * TILE_SIZE - offset.y;
    result.fill(0);
    for (let sy = Math.floor(top / TILE_SIZE); sy * TILE_SIZE < top + TILE_SIZE; sy++) {
      for (let sx = Math.floor(left / TILE_SIZE); sx * TILE_SIZE < left + TILE_SIZE; sx++) {
        const data = tiles.get(`${sx},${sy}`);
        if (!data) {
          continue;
        }

        const tile = decode(data);
        const x = Math.max(left, sx * TILE_SIZE);
        const length = (Math.min(left + TILE_SIZE, (sx + 1) * TILE_SIZE) - x) * 4;
        const bottom = Math.min(top + TILE_SIZE, (sy + 1) * TILE_SIZE);
        for (let y = Math.max(top, sy * TILE_SIZE); y < bottom; y++) {
          const from = ((y - sy * TILE_SIZE) * TILE_SIZE + x - sx * TILE_SIZE) * 4;
          result.set(tile.subarray(from, from + length), ((y - top) * TILE_SIZE + x - left) * 4);
        }
      }
    }

    const after = tileHasAlpha(result) ? retain(packTileCopy(result)) : undefined;
    if (tiles.has(key) || after) {
      changes.push({ layerId, key, before: original.get(key), after });
    }

    await pause();
  }

  return changes;
}

/**
 * Wait out the stream of handle moves, then compute into private tiles. No edit is published until
 * end takes the matching result. A new placement can interrupt at a yield or the next GPU readback.
 */
function prepareTransform(context: DocumentEditContext, snapshot: TransformSession, current: () => boolean) {
  let canceled = false;
  const check = () => {
    if (canceled || !current()) {
      throw new Error('Transform preview superseded.');
    }
  };
  const prepare = () => attempt(() => materialize(context, sourceLayer(context, snapshot), snapshot, check));
  let pending: ReturnType<typeof prepare> | undefined;
  const timer = setTimeout(() => {
    if (current()) {
      pending = prepare();
    }
  }, 80);

  return {
    cancel() {
      clearTimeout(timer);
      canceled = true;
      pending = undefined;
    },
    async take(revision: number) {
      clearTimeout(timer);
      if (revision !== context.revision || !current()) {
        canceled = true;
        return undefined;
      }

      const result = await pending;
      // A failed speculative pass must not prevent a regular apply, e.g. after renderer recovery.
      return result?.ok && current() ? result.value : undefined;
    }
  };
}

/** Materializes pixels and selection together so the runtime can commit a single undo step. */
async function materialize(
  context: DocumentEditContext,
  layer: ReturnType<typeof sourceLayer>,
  session: TransformSession,
  check?: () => void
) {
  const offset = integerOffset(session);
  // A copy goes to an empty layer, where nothing was lifted from and nothing is selected.
  const copy = session.stamped && { ...session, original: new Map<string, TileData>(), selection: undefined };
  const drawn = offset
    ? await (copy ? translateLayer(copy, offset, check) : translated(context, layer, session, offset, check))
    : await transformed(context, copy ?? session, check);
  const changes = copy ? drawn.filter(({ after }) => after) : drawn;
  check?.();

  if (session.selection) {
    const selection = offset
      ? translateSelection(session.selection, offset)
      : await transformedSelection(context, session, session.selection, check);
    return { changes, selection };
  }

  if (context.floating.prepareOverview && !copy && changes.length >= 16) {
    // A tile-aligned move reuses storage references. Their pixels are still in the lifted raster.
    const loaded =
      offset && offset.x % TILE_SIZE === 0 && offset.y % TILE_SIZE === 0
        ? (key: string) => {
            const [x, y] = tileCoordinates(key);
            return session.tiles.get(`${x - offset.x / TILE_SIZE},${y - offset.y / TILE_SIZE}`);
          }
        : undefined;
    const overview = await context.floating.prepareOverview(session.layerId, changes, check, loaded);
    return { changes, overview };
  }

  return { changes };
}

/** Cut the source and resample only affected destination tiles, packing each before the next allocation. */
async function transformed(context: DocumentEditContext, session: TransformSession, check?: () => void) {
  const placement = await placeRaster(session, session, check);
  const retain = resultBudget(session.original);
  const keys = new Set([...session.tiles.keys(), ...placement.targets.keys()]);
  const changes: TileChange[] = [];

  // Areas with retained background need a single source-over blend before rounding. Keep these on the CPU.
  const resample = gpuSampler(context, session, placement.targets.size);
  if (resample) {
    const targets = new Map(placement.targets);
    if (session.selection) {
      for (const key of targets.keys()) {
        if (
          session.original.has(key) &&
          (!session.tiles.has(key) || tileCoverage(session.selection, ...tileCoordinates(key)).kind !== 'inside')
        ) {
          targets.delete(key);
        }
      }
    }

    if (targets.size) {
      await resample(session, placement.mapping, targets, (key, pixels) => {
        check?.();
        keys.delete(key);
        const after = tileHasAlpha(pixels) ? retain(packTileCopy(pixels)) : undefined;
        if (after || session.tiles.has(key)) {
          changes.push({ layerId: session.layerId, key, before: session.original.get(key), after });
        }
      });
    }
  }

  const pause = workYield(check);
  for (const key of keys) {
    const before = session.original.get(key);
    const lifted = session.tiles.get(key);
    const result = new Uint8Array(TILE_BYTES);
    if (before && session.selection) {
      const [tx, ty] = tileCoordinates(key);
      const coverage = tileCoverage(session.selection, tx, ty);
      if (!lifted || coverage.kind !== 'inside') {
        result.set(await context.readTile(before));
      }

      if (lifted && coverage.kind === 'partial') {
        const pixels = unpackTile(lifted);
        for (let i = 0; i < result.length; i += 4) {
          if (pixels[i + 3]) {
            const kept = 255 - coverage.coverage[i / 4]!;
            for (let c = 0; c < 4; c++) {
              result[i + c] = Math.round((result[i + c]! * kept) / 255);
            }
          }
        }
      }
    }

    if ((await placement.draw(key, result)) || lifted) {
      changes.push({
        layerId: session.layerId,
        key,
        before,
        after: tileHasAlpha(result) ? retain(packTile(result)) : undefined
      });
    }

    await pause();
  }

  return changes;
}

/**
 * Resample coverage directly, including selected tiles without paint. For an inverted selection transform
 * its finite holes so the infinite background stays implicit. Warp coordinates refer to the lifted bounds.
 */
async function transformedSelection(
  context: DocumentEditContext,
  session: TransformSession,
  selection: SelectionMask,
  check?: () => void
): Promise<SelectionMask> {
  const finite = selection.outside ? invertSelection(selection) : selection;
  const raster = await transformRaster(new Map(finite.tiles), 1, check);
  if (!raster) {
    return selection;
  }

  if (session.warp) {
    raster.bounds = session.bounds;
  }

  const placement = await placeRaster(raster, session, check);
  const retain = resultBudget(raster.tiles);
  const tiles = new Map<string, Uint8Array>();
  const pause = workYield(check);
  const resample = gpuSampler(context, session, placement.targets.size);
  const applied =
    resample &&
    (await resample(raster, placement.mapping, placement.targets, (key, pixels) => {
      check?.();
      const coverage = new Uint8Array(TILE_SIZE * TILE_SIZE);
      for (let i = 0; i < coverage.length; i++) {
        coverage[i] = pixels[i * 4]!;
      }
      if (coverage.some((value) => value !== 0)) {
        tiles.set(key, retain(coverage));
      }
    }));
  if (!applied) {
    for (const key of placement.targets.keys()) {
      const tile = new Uint8Array(TILE_SIZE * TILE_SIZE);
      if (await placement.draw(key, tile)) {
        tiles.set(key, retain(tile));
      }

      await pause();
    }
  }

  const moved = { outside: 0 as const, tiles };
  return selection.outside ? invertSelection(moved) : moved;
}

/** Small marks are cheaper on the CPU. Larger smooth placements amortize GPU upload and readback. */
function gpuSampler(context: DocumentEditContext, session: TransformSession, count: number) {
  return count >= 16 && session.interpolation === 'smooth' ? context.floating.resampleTiles : undefined;
}

/**
 * The runtime commits a single atomic list. Allow one document budget of growth beyond the packed source so a
 * runaway zoom cannot exhaust memory before the document gets to check its own limits. Paged layers can already
 * exceed the in-memory document budget, so keep room for their existing size.
 */
function resultBudget(source: ReadonlyMap<string, TileData>) {
  let available = MAX_DOCUMENT_BYTES;
  for (const tile of source.values()) {
    available += tile.byteLength;
  }

  return (tile: Uint8Array) => {
    available -= tile.byteLength;
    if (available < 0) {
      throw new Error('The transform needs too much memory. Reduce its scale.');
    }

    return tile;
  };
}

/** The transform that changes nothing. */
const identity: Projective = [1, 0, 0, 0, 1, 0, 0, 0, 1];
