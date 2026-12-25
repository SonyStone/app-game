import type { LayerAction, LayerPlace } from './operations/layerAction';
import type { BlendMode } from '@app-game/paint-gpu/blendModes';
import type { PsdNewDocumentContext } from '@app-game/psd';
import type { AdjustmentSettings } from './adjustments';
import type { ColorTable } from './colorTable';
import {
  coverageTile,
  isMaskTile,
  MASK_TILE_PIXELS,
  maskInfo,
  newMask,
  unpackMaskTile,
  type LayerMask,
  type MaskInfo,
  type MaskPatch
} from './layerMask';
import {
  blendsWithClipped,
  editLayerTree,
  MAX_FOLDERS,
  orderLayerTree,
  shownLayers,
  siblingBelow,
  subtreeIds,
  withParent,
  type EffectCoverage,
  type ShownLayer
} from './layerTree';
import { orderEffects, type LayerEffect } from './layerEffects';
import { packTile, type TileData } from './tilePixels';
import { canonicalJson, snapshotFeatures } from './documentFeatures';
export type { BlendMode } from '@app-game/paint-gpu/blendModes';
export type { LayerAction } from './operations/layerAction';
export type { LayerMask, MaskInfo, MaskPatch } from './layerMask';
export { TILE_BYTES } from './tilePixels';

/** A raster layer. Immutable tiles store raw or losslessly packed premultiplied sRGB RGBA8. */
export type Layer = {
  /** Marks a raster layer where saved nodes need it; the document's own rasters leave it out. */
  kind?: 'raster';
  id: string;
  /** The folder the layer is in; absent at the root. See `layerTree`. */
  parentId?: string;
  name: string;
  visible: boolean;
  opacity: number;
  blend: BlendMode;
  /**
   * Fill, from 0 to 1; absent when full. It fades the layer as opacity does, except in the modes `fillShapesBlend`
   * names, where it acts inside the blend.
   */
  fill?: number;
  /** As a clipping base, it blends apart from the layers clipped to it; see `blendsWithClipped`. */
  clipsApart?: true;
  /**
   * Transparency joins Fill inside the blend, in the modes `fillShapesBlend` names, instead of fading its result:
   * Photoshop's "Transparency Shapes Layer" switched off, as it reads Color Dodge, Color Burn and Difference layers of
   * old files.
   */
  alphaFills?: true;
  /**
   * Makes the layer an adjustment: it has no pixels, nothing paints on it but its mask, and it recolors what is below
   * through the table, within its mask, clipping and opacity.
   */
  adjustment?: ColorTable;
  /** What `adjustment` was made of, for the adjustments Paint can edit; see `setAdjustment` of {@link createDocument}. */
  adjustmentSettings?: AdjustmentSettings;
  /**
   * The layer effects Paint draws, bottom first, on the shape the layer has: around it and over its pixels, before its
   * opacity. The pixels do not have them, and an adjustment shows none.
   */
  effects?: readonly LayerEffect[];
  /** What the layer is in the Photoshop document it was opened from; see `PsdOrigin`. */
  psd?: PsdOrigin;
  /** Painting keeps the alpha of the layer's pixels: it recolors them and leaves transparent pixels transparent. */
  alphaLock?: boolean;
  /**
   * The layer shows only within the shape of its clipping base, the nearest unclipped layer below: it colors the
   * base's pixels and leaves their alpha. The base and its clipped layers then blend as one, with the base's mode and
   * opacity (see `blendsWithClipped`, which also names the bases that work otherwise). A hidden base hides its clipped
   * layers; a clipped layer with no layer below shows as an ordinary layer.
   */
  clipping?: boolean;
  /** The layer's raster mask, if it has one; see `LayerMask`. */
  mask?: LayerMask;
  tiles: Map<string, TileData>;
};
/**
 * A folder of the layer tree. It owns no pixels, and hiding it hides everything inside it. A new folder is Pass
 * Through at full strength: it shows its layers as they are, so wrapping layers in a visible folder changes nothing
 * on the canvas. With another blend mode it composites isolated: its layers are composited together on their own,
 * then the result is blended into what is below once, with the folder's blend mode and opacity. Pass Through below
 * full opacity fades: its layers composite onto what is below as they are, and the folder's opacity interpolates
 * between what was below and that result (see `groupMode`). A folder can be the clipping base of the clipped layers
 * right above it (see `clipBases`); it cannot be clipped itself, so `clipping` is always absent.
 */
export type LayerGroup = {
  kind: 'group';
  id: string;
  /** The folder the folder is in; absent at the root. */
  parentId?: string;
  name: string;
  /** Hides the folder and everything inside it, whatever their own visibility. */
  visible: boolean;
  /** From 0 to 1; see {@link LayerGroup} for how it applies in each mode. */
  opacity: number;
  blend: GroupBlendMode;
  /**
   * Fill, from 0 to 1; absent when full. It fades the layer as opacity does, except in the modes `fillShapesBlend`
   * names, where it acts inside the blend.
   */
  fill?: number;
  /** As a clipping base, it blends apart from the layers clipped to it; see `blendsWithClipped`. */
  clipsApart?: true;
  /**
   * Transparency joins Fill inside the blend, in the modes `fillShapesBlend` names, instead of fading its result:
   * Photoshop's "Transparency Shapes Layer" switched off, as it reads Color Dodge, Color Burn and Difference layers of
   * old files.
   */
  alphaFills?: true;
  /**
   * The layer effects Paint draws, bottom first, on the shape of what is inside: around it and over it, before its
   * opacity. A Pass Through folder with effects composites as a Normal one.
   */
  effects?: readonly LayerEffect[];
  /** What the folder is in the Photoshop document it was opened from; see `PsdOrigin`. */
  psd?: PsdOrigin;
  /** Always absent: a folder cannot be clipped. */
  clipping?: boolean;
  /**
   * The folder's raster mask, if it has one; it scales the folder's composite (see `LayerMask`). A Pass Through folder
   * with an enabled mask fades, by its opacity times the mask (see `groupMode`).
   */
  mask?: LayerMask;
};
/**
 * What a layer or folder is in the Photoshop document the drawing was opened from (`PsdSource`), beyond what Paint
 * edits. It stays with the node, its copies included, so that saving a PSD puts it back.
 */
export type PsdOrigin = {
  /** The node's record in the source. */
  record: number;
  /**
   * What makes the layer's pixels, which show it as Photoshop last drew it. Painting on the layer drops this, and
   * with it the text, smart object, shape or fill in a saved PSD; undo brings it back.
   */
  content?: 'text' | 'smart-object' | 'shape' | 'fill' | 'adjustment';
  /** An adjustment's name, such as Curves. */
  label?: string;
  /** Layer effects the canvas does not show; a saved PSD keeps them. */
  effects?: readonly string[];
  /** Other settings the canvas does not show; a saved PSD keeps them. */
  hidden?: readonly ('blend-if' | 'knockout' | 'channels' | 'artboard' | 'clipped-folder' | 'blend-mode' | 'adjustment')[];
};

/**
 * The Photoshop document the drawing was opened from, without its colors (`PsdLayeredDocument.source`), cut into
 * pieces of `TILE_BYTES` bytes, the last one padded, that are stored and saved like tiles.
 */
export type PsdSource = {
  /** Its canvas, whose top-left corner is the drawing's origin. */
  width: number;
  height: number;
  /** Bytes of the source. */
  length: number;
  pieces: readonly TileData[];
};

/** How a folder blends: Pass Through, or one of the raster blend modes, which isolates it; see {@link LayerGroup}. */
export type GroupBlendMode = 'pass-through' | BlendMode;
/** A node of the layer tree: a raster layer or a folder. */
export type DocumentNode = Layer | LayerGroup;
/** The serializable user-visible properties of a raster layer, its mask's without the mask's tiles. */
export type RasterInfo = Omit<Layer, 'tiles' | 'mask'> & { mask?: MaskInfo };
/** The serializable user-visible properties of a folder, its mask's without the mask's tiles. */
export type GroupInfo = Omit<LayerGroup, 'mask'> & { mask?: MaskInfo };
/** The serializable user-visible properties of a node: a raster layer's or a folder's. */
export type LayerInfo = RasterInfo | GroupInfo;
/**
 * Before/after tile snapshots for one user action. Undefined means the tile did not exist. `layerId` names the plane
 * the tile belongs to: a raster layer's id for its colour pixels (premultiplied RGBA8, `packTile`), or a mask's id for
 * that mask's stored coverage (`packMaskTile`). Mask ids never collide with node ids.
 */
export type TileChange = {
  layerId: string;
  key: string;
  before: TileData | undefined;
  after: TileData | undefined;
};
/** One undoable step as edits read it; see `undoSteps` of {@link createDocument}. */
export type HistoryStep = { readonly id: number; readonly changes: readonly Readonly<TileChange>[] };
type HistoryEntry = {
  id: number;
  before: LayerInfo[];
  after: LayerInfo[];
  activeBefore: string;
  activeAfter: string;
  /** Whether the active node's mask was the paint target before and after; absent in older handoffs, read as false. */
  maskBefore?: boolean;
  maskAfter?: boolean;
  tiles: TileChange[];
  bytes: number;
};

/** Creation identity and allocated layer IDs retained in Paint checkpoints and portable drawings. */
export type PsdDocumentIdentity = {
  /** Original Paint creation facts; opening a legacy/imported drawing starts a new Paint identity. */
  creation: PsdNewDocumentContext['creation'];
  /** Monotonic allocation prevents reusing deleted layer IDs. */
  nextLayerId: number;
  /** Includes deleted layers so undo can reuse their identities. Times are Unix seconds. */
  layers: Record<string, { id: number; time: number }>;
};

/**
 * Owns the layer tree, persisted features and bounded tile history. GPU resources cache committed tile versions.
 *
 * The tree is one list of nodes, raster layers and folders, in canonical order (see `layerTree`). Every command that
 * changes it, or a node's properties, is one undo step that records the whole list before and after; history replays
 * those lists, so undoing restores structure and pixels together.
 */
export function createDocument({ paged, allocateId = () => crypto.randomUUID(), features: initialFeatures }: {
  paged?: boolean;
  /** Supplies new layer and mask IDs. Defaults to random UUIDs in a normal document. */
  allocateId?: () => string;
  /** The registered features' initial persisted values. */
  features?: Readonly<Record<string, unknown>>;
} = {}) {
  let nodes: DocumentNode[] = [newLayer('layer-1', 'Layer 1')];
  let active = 'layer-1';
  /** Whether strokes and pixel edits change the active node's mask rather than its pixels; see `activeTarget`. */
  let maskTarget = false;
  let psdIdentity = newPsdIdentity();
  /** See the document's `psdSource`. */
  let psdSource: PsdSource | undefined;
  /** Layers blend in linear light ("Smooth color") rather than in encoded sRGB, for every blend mode. */
  let linearBlending = true;
  let features = snapshotFeatures(initialFeatures ?? {});
  let revision = 0;
  let layerRevision = 0;
  const advanceLayers = () => {
    layerRevision = ++revision;
  };
  let nextHistoryId = 0,
    baseHistoryId = 0;
  let historySource: HistorySource = { id: 0, label: 'Opened document', layers: cloneLayers(rasters(nodes)) };
  const undo: HistoryEntry[] = [],
    redo: HistoryEntry[] = [];
  let historyBytes = 0;
  let effectCoverage: EffectCoverage = new Map();
  /** `shownLayers` of `nodes`, made again whenever a change replaces `nodes` or the coverage of effects. */
  let shown = { nodes, layers: shownLayers(nodes) };
  const shownNow = () => {
    if (shown.nodes !== nodes) {
      shown = { nodes, layers: shownLayers(nodes, effectCoverage) };
    }

    return shown.layers;
  };
  const info = (): LayerInfo[] => nodes.map(nodeInfo);
  const apply = (entry: HistoryEntry, direction: 'before' | 'after', touch = true) => {
    nodes = withTiles(entry[direction], nodes);
    const byPlane = planes(nodes);
    for (const change of entry.tiles) {
      const tiles = byPlane.get(change.layerId);
      const pixels = change[direction];
      if (pixels) tiles?.set(change.key, pixels);
      else tiles?.delete(change.key);
    }
    active = direction === 'before' ? entry.activeBefore : entry.activeAfter;
    maskTarget = !!(direction === 'before' ? entry.maskBefore : entry.maskAfter) && !!node(active)?.mask;
    if (touch) {
      touchPsdLayers(psdIdentity, entry);
    }
  };
  const record = (value: Omit<HistoryEntry, 'id'>) => {
    touchPsdLayers(psdIdentity, value);
    const entry = { ...value, id: ++nextHistoryId };
    for (const entry of redo) historyBytes -= entry.bytes;
    redo.length = 0;
    undo.push(entry);
    historyBytes += entry.bytes;
    while (undo.length > 1 && (historyBytes > (paged ? 1024 * 1048576 : HISTORY_BYTES) || undo.length > 100)) {
      const removed = undo.shift()!;
      historyBytes -= removed.bytes;
      baseHistoryId = removed.id;
    }
    advanceLayers();
  };
  const node = (id: string) => nodes.find((candidate) => candidate.id === id);
  const activeLayer = () => shownNow().find((layer) => layer.id === active && !layer.adjustment);
  /** The topmost raster layer, which becomes active when the active node goes. */
  const topLayer = () => rasters(nodes).at(-1)!.id;
  const pixelBytes = (source = nodes) => {
    let total = 0;
    for (const tiles of planes(source).values()) {
      for (const tile of tiles.values()) {
        total += tile.byteLength;
      }
    }
    return total;
  };
  const tileCount = () => [...planes(nodes).values()].reduce((n, tiles) => n + tiles.size, 0);
  /** The paint target; see `activeTarget`. */
  const target = (): ActiveTarget => {
    const current = node(active);
    if (maskTarget && current?.mask) {
      return { type: 'mask', id: current.mask.id };
    }

    return current?.kind === 'group' || current?.adjustment ? { type: 'none' } : { type: 'pixels' };
  };
  /** Records a change of the tree whose infos were `before`, the active node `activeBefore`, and its tile changes. */
  const recordChange = (before: LayerInfo[], activeBefore: string, maskBefore: boolean, tiles: TileChange[]) => {
    record({
      before,
      after: info(),
      activeBefore,
      activeAfter: active,
      maskBefore,
      maskAfter: maskTarget,
      tiles,
      bytes: tileBytes(tiles)
    });
  };
  return {
    /** Selects a retained history state without changing current pixels or undo/redo position.
     * Selected immutable versions stay pinned even if their undo entry is pruned or branched away.
     */
    selectHistorySource(id: number) {
      if (id === historySource.id) return;
      const states = [baseHistoryId, ...undo.map((entry) => entry.id), ...[...redo].reverse().map((entry) => entry.id)];
      const target = states.indexOf(id);
      if (target < 0) throw new Error('This history state is no longer available.');
      let snapshot = cloneLayers(historyLayers(nodes));
      for (let index = undo.length; index > target; index--)
        snapshot = projectHistory(snapshot, undo[index - 1]!, 'before');
      for (let index = undo.length; index < target; index++)
        snapshot = projectHistory(snapshot, redo[redo.length - 1 - (index - undo.length)]!, 'after');
      historySource = { id, label: id === 0 ? 'Opened document' : `State ${id}`, layers: snapshot };
      advanceLayers();
    },
    /** Borrowed read-only source for the active tool; an absent layer cannot be restored from that state. */
    historySourceLayer(id: string) {
      return historySource.layers.find((layer) => layer.id === id);
    },
    /** Structured-cloneable session handoff; tile versions also participate in persist/GC. */
    historySourceSnapshot(): HistorySource {
      return { ...historySource, layers: cloneLayers(historySource.layers) };
    },
    /** Restores a process-owned handoff after document loading, not data from an imported paint file. */
    restoreHistorySource(source: HistorySource) {
      historySource = { ...source, layers: cloneLayers(source.layers) };
      nextHistoryId = Math.max(nextHistoryId, source.id) + 1;
      baseHistoryId = nextHistoryId;
      advanceLayers();
    },
    /** Replaces resident snapshots with immutable disk references, including history. */
    persist(capture: (pixels: TileData) => TileData) {
      for (const tiles of [...planes(nodes).values(), ...historySource.layers.map((layer) => layer.tiles)])
        for (const [key, pixels] of tiles) tiles.set(key, capture(pixels));
      for (const entry of [...undo, ...redo])
        for (const tile of entry.tiles) {
          if (tile.before) tile.before = capture(tile.before);
          if (tile.after) tile.after = capture(tile.after);
        }
      if (psdSource) {
        psdSource = { ...psdSource, pieces: psdSource.pieces.map(capture) };
      }
    },
    /** Current, undoable and selected-source versions that must survive storage garbage collection. */
    *snapshots(): Generator<TileData> {
      for (const tiles of [...planes(nodes).values(), ...historySource.layers.map((layer) => layer.tiles)])
        yield* tiles.values();
      for (const entry of [...undo, ...redo])
        for (const tile of entry.tiles) {
          if (tile.before) yield tile.before;
          if (tile.after) yield tile.after;
        }
      if (psdSource) {
        yield* psdSource.pieces;
      }
    },
    /**
     * The layer tree: raster layers and folders in canonical order (see `layerTree`), each with its own properties.
     * Read-only; change it through `changeLayer`, `commit` and `mergeDown`.
     */
    get nodes(): readonly DocumentNode[] {
      return nodes;
    },
    /**
     * The raster layers bottom to top, in compositing order, as they show on the canvas (see `shownLayers`): a layer
     * inside a hidden folder reads as hidden, a clipped one without a clipping base among its siblings as unclipped,
     * and each names the folders around it that composite on their own. What renders, exports and samples the drawing
     * reads; a layer's own properties are in `nodes`. Without folders, the same objects as `nodes`.
     */
    get layers(): ShownLayer[] {
      return shownNow() as ShownLayer[];
    },
    /**
     * Gives the layers where their effects paint, as `createEffectCoverage` derives it from `nodes`; effects without
     * coverage do not show. Not a change of the drawing. Returns whether `coverage` is another map than before.
     */
    setEffectCoverage(coverage: EffectCoverage) {
      if (coverage === effectCoverage) {
        return false;
      }

      effectCoverage = coverage;
      shown = { nodes, layers: shownLayers(nodes, coverage) };
      return true;
    },
    /** Where the effects of nodes paint, as `setEffectCoverage` last gave it. */
    get effectCoverage() {
      return effectCoverage;
    },
    /** Changes when committed layer state or persisted features change. Preview stamps leave it alone. */
    get revision() {
      return revision;
    },
    /** Revision of the layer state used by pixel edits, previews and live sync. */
    get layerRevision() {
      return layerRevision;
    },
    /** Resumes the source's revision numbers after loading an isolated intent checkpoint. */
    restoreRevisions(next: { document: number; layer: number }) {
      revision = next.document;
      layerRevision = next.layer;
    },
    /** Immutable persisted feature values, including features this runtime does not register. */
    get features(): Readonly<Record<string, unknown>> {
      return features;
    },
    /** Versions a feature change without adding an undo step or invalidating the pixel preview. */
    setFeature(id: string, next: unknown, legacy = false) {
      const serialize = legacy ? JSON.stringify : canonicalJson;
      if (Object.hasOwn(features, id) && serialize(features[id]) === serialize(next)) {
        return false;
      }

      features = Object.freeze({ ...features, ...snapshotFeatures({ [id]: next }) });
      // Version 1 tapes used unversioned feature changes. Their selection commands refer to those revisions.
      if (!legacy) {
        revision++;
      }
      return true;
    },
    /** Id of the active node: the raster layer strokes paint on, or a folder, which nothing paints on. */
    get activeId() {
      return active;
    },
    /** The active node, raster layer or folder, with its own properties. */
    get activeNode(): DocumentNode {
      return node(active)!;
    },
    /** The active raster layer as it shows (see `layers`), or undefined while a folder is active. */
    get activeLayer(): Layer | undefined {
      return activeLayer();
    },
    /**
     * What strokes and pixel edits change: the active raster layer's `pixels`, the active node's `mask` (by mask id),
     * or `none` while a folder without its mask as the target is active. `select` with a `target` chooses it; a node
     * that loses its mask goes back to its pixels.
     */
    get activeTarget(): ActiveTarget {
      return target();
    },
    /** The active node's mask while it is the paint target (see `activeTarget`), with its tiles. */
    get activeMask(): LayerMask | undefined {
      return maskTarget ? node(active)?.mask : undefined;
    },
    /**
     * The active raster layer as it shows (see `layers`). Throws while a folder is active: code that may run then
     * reads `activeLayer`.
     */
    get active(): Layer {
      const layer = activeLayer();
      if (!layer) {
        throw new Error(
          node(active)?.kind === 'group'
            ? 'A folder is selected; select a layer to paint on.'
            : 'An adjustment is selected; select a layer with pixels to paint on.'
        );
      }

      return layer;
    },
    /** Node `id` with its own properties, if the drawing has it. */
    node,
    get historyBytes() {
      return historyBytes;
    },
    /** Returns a lightweight snapshot for the UI; never sends pixels over this interface. */
    state() {
      const layer = activeLayer();
      return {
        revision,
        layerRevision,
        historySource: { id: historySource.id, label: historySource.label },
        historyCurrentId: undo.at(-1)?.id ?? baseHistoryId,
        historyStates: [
          { id: baseHistoryId, label: baseHistoryId === 0 ? 'Opened document' : `State ${baseHistoryId}` },
          ...[...undo, ...[...redo].reverse()].map((entry) => ({ id: entry.id, label: `State ${entry.id}` }))
        ],
        /**
         * The raster layers bottom to top, in compositing order, each with its own properties, `parentId` naming its
         * folder; `tileCount` is the number of tiles holding paint, 0 for an empty layer. Folders are in `nodes`.
         */
        layers: rasters(nodes).map((raster) => {
          const { kind: _kind, ...state } = nodeState(raster) as RasterState;
          return state;
        }),
        /**
         * The layer tree in canonical order (see `layerTree`): raster layers and folders, told apart by `kind`. A node
         * with a mask carries its properties and `tileCount`, never its tiles.
         */
        nodes: nodes.map(nodeState),
        /** The active node: a raster layer, or a folder, which strokes and pixel edits cannot change. */
        activeId: active,
        /** What strokes and pixel edits change; see the document's `activeTarget`. */
        activeTarget: target(),
        /**
         * Whether strokes and pixel edits can change the paint target: the pixels of a raster layer that shows, itself
         * and every folder it is in visible, or the mask of a node that shows. Strokes on anything else are ignored,
         * and pixel edits refused.
         */
        activePaintable: maskTarget ? nodeShows(nodes, active) : !!layer?.visible,
        /** Layers blend in linear light ("Smooth color") rather than in encoded sRGB; see `setLinearBlending`. */
        linearBlending,
        canUndo: undo.length > 0,
        canRedo: redo.length > 0,
        pixelBytes: pixelBytes(),
        tileCount: tileCount()
      };
    },
    /**
     * Commits pixels and an optional new raster layer, which goes right above the active node in the same folder, as
     * one atomic history entry.
     */
    commit(tiles: TileChange[], addedLayer?: RasterInfo) {
      if (!tiles.length) return;
      if (addedLayer && (rasters(nodes).length >= MAX_LAYERS || node(addedLayer.id)))
        throw new Error(`Cannot add this layer. A drawing can contain at most ${MAX_LAYERS} unique layers.`);
      const masks = maskOwners(nodes);
      tiles = tiles.map((tile) => {
        const mask = masks.get(tile.layerId)?.mask;
        return {
          ...tile,
          after: mask
            ? maskTile(tile.after, mask.outside)
            : tile.after instanceof Uint8Array
              ? packTile(tile.after)
              : tile.after
        };
      });
      // Paged documents only limit tile count. A single stroke must not scan every stored version.
      const count =
        tileCount() + tiles.reduce((n, tile) => n + Number(Boolean(tile.after)) - Number(Boolean(tile.before)), 0);
      const exceedsBytes = !paged &&
        pixelBytes() + tiles.reduce((n, tile) => n + (tile.after?.byteLength ?? 0) - (tile.before?.byteLength ?? 0), 0) >
          MAX_DOCUMENT_BYTES;
      if (count > MAX_DOCUMENT_TILES || exceedsBytes) {
        throw new Error(
          'The drawing reached its storage budget. The last stroke was not added. Save your drawing before freeing space.'
        );
      }

      const entry: Omit<HistoryEntry, 'id'> = {
        before: info(),
        after: info(),
        activeBefore: active,
        activeAfter: active,
        maskBefore: maskTarget,
        maskAfter: maskTarget,
        tiles,
        bytes: tileBytes(tiles)
      };
      const painted = new Set(tiles.map(({ layerId }) => layerId));
      entry.after = entry.after.map((info) => (painted.has(info.id) ? withoutContent(info) : info));
      if (addedLayer) {
        const anchor = node(active)!;
        const tree = editLayerTree(entry.after);
        const { mask: _mask, ...added } = addedLayer;
        tree.insert(added, { parentId: anchor.parentId ?? null, anchorId: anchor.id, side: 'above' });
        entry.after = tree.result();
        entry.activeAfter = addedLayer.id;
        entry.maskAfter = false;
      }
      apply({ ...entry, id: nextHistoryId + 1 }, 'after');
      record(entry);
    },
    /**
     * Changes the layer tree or a node's properties as a single undoable action; see {@link LayerAction}. Validates
     * before changing anything: a command that cannot apply throws, or does nothing where `LayerAction` says so, and
     * then records no undo step. Selection itself is not history.
     */
    changeLayer(action: LayerAction) {
      if (action.type === 'select') {
        const selected = node(action.id);
        if (selected) {
          active = action.id;
          maskTarget = action.target === 'mask' && !!selected.mask;
          advanceLayers();
        }
        return;
      }
      const before = info(),
        activeBefore = active,
        maskBefore = maskTarget;
      const tiles: TileChange[] = [];
      let next: DocumentNode[] = nodes;
      switch (action.type) {
        case 'add':
        case 'add-group': {
          const created =
            action.type === 'add'
              ? newLayer(allocateId(), `Layer ${rasters(nodes).length + 1}`)
              : newGroup(allocateId(), `Group ${folders(nodes).length + 1}`);
          if (action.type === 'add' && action.patch) {
            checkPatch(created, action.patch);
            Object.assign(created, action.patch);
          }
          checkCapacity(nodes, created.kind === 'group' ? 0 : 1, created.kind === 'group' ? 1 : 0);
          const tree = editLayerTree(nodes);
          tree.insert(created, action.place ?? { parentId: null, side: 'above' });
          next = tree.result();
          active = created.id;
          break;
        }
        case 'update': {
          const current = node(action.id);
          if (!current) return;
          checkPatch(current, action.patch);
          const patch = action.patch.effects
            ? { ...action.patch, effects: orderEffects(action.patch.effects) }
            : action.patch;
          next = nodes.map((node) => (node.id === action.id ? ({ ...node, ...patch } as DocumentNode) : node));
          break;
        }
        case 'merge-down':
          throw new Error('Merge layers through the runtime, which reads their pixels.');
        case 'duplicate': {
          const ids = subtreeIds(nodes, action.id);
          if (!ids.length) return;
          const copied = ids.map((id) => node(id)!);
          checkCapacity(nodes, rasters(copied).length, folders(copied).length);
          const copiedPlanes = [...planes(copied).values()];
          const copiedTiles = copiedPlanes.reduce((n, tiles) => n + tiles.size, 0);
          if (
            tileCount() + copiedTiles > MAX_DOCUMENT_TILES ||
            (!paged && pixelBytes() + pixelBytes(copied) > MAX_DOCUMENT_BYTES)
          ) {
            throw new Error('The drawing reached its storage budget. The layer was not duplicated.');
          }

          const fresh = new Map(ids.map((id) => [id, allocateId()]));
          // Tile versions are immutable, so the copies share them until either layer is painted.
          const copies = copied.map((source): DocumentNode => {
            const top = source.id === action.id;
            const placed = withParent(
              { ...source, id: fresh.get(source.id)!, name: top ? `${source.name} copy` : source.name },
              top ? source.parentId : fresh.get(source.parentId!)
            );
            const mask = placed.mask && { ...placed.mask, id: allocateId(), tiles: new Map(placed.mask.tiles) };
            const copy = mask ? { ...placed, mask } : placed;
            return copy.kind === 'group' ? copy : { ...copy, tiles: new Map(copy.tiles) };
          });
          for (const [layerId, planeTiles] of planes(copies))
            for (const [key, after] of planeTiles) tiles.push({ layerId, key, before: undefined, after });
          // Right after the source's subtree, which ends with the source, the copy is its sibling right above it.
          const end = nodes.findIndex((node) => node.id === action.id) + 1;
          next = [...nodes.slice(0, end), ...copies, ...nodes.slice(end)];
          active = fresh.get(action.id)!;
          break;
        }
        case 'move': {
          const current = node(action.id);
          if (!current) return;
          const tree = editLayerTree(nodes);
          const parentId = current.parentId ?? null;
          const siblings = tree.children(parentId);
          const anchorId = siblings[siblings.indexOf(action.id) + action.direction];
          if (anchorId === undefined) return;
          tree.move(action.id, { parentId, anchorId, side: action.direction > 0 ? 'above' : 'below' });
          next = tree.result();
          break;
        }
        case 'reorder': {
          const current = node(action.id);
          if (!current || !Number.isInteger(action.index)) return;
          const tree = editLayerTree(nodes);
          const parentId = current.parentId ?? null;
          const siblings = tree.children(parentId);
          const index = siblings.indexOf(action.id);
          if (index === action.index || action.index < 0 || action.index >= siblings.length) return;
          // Past its old place, the layer lands above the sibling now at `index`; otherwise below it.
          const anchorId = siblings[action.index]!;
          tree.move(action.id, { parentId, anchorId, side: action.index > index ? 'above' : 'below' });
          next = tree.result();
          break;
        }
        case 'relocate': {
          const current = node(action.id);
          if (!current) return;
          if (action.clipping !== undefined) checkPatch(current, { clipping: action.clipping });
          const tree = editLayerTree(nodes);
          tree.move(action.id, { parentId: action.parentId, anchorId: action.anchorId, side: action.side });
          next = tree.result();
          if (action.clipping !== undefined && !!current.clipping !== action.clipping) {
            next = next.map((node) =>
              node.id === action.id ? ({ ...node, clipping: action.clipping } as DocumentNode) : node
            );
          }
          break;
        }
        case 'group': {
          const members = outermost(nodes, action.ids);
          if (!members.length) return;
          checkCapacity(nodes, 0, 1);
          const top = node(members.at(-1)!)!;
          const group = newGroup(allocateId(), `Group ${folders(nodes).length + 1}`);
          const tree = editLayerTree(nodes);
          tree.insert(group, { parentId: top.parentId ?? null, anchorId: top.id, side: 'above' });
          // Bottom first, each member goes on top of the ones before it, keeping their order.
          for (const id of members) tree.move(id, { parentId: group.id, side: 'above' });
          next = tree.result();
          active = group.id;
          break;
        }
        case 'ungroup': {
          const group = node(action.id);
          if (group?.kind !== 'group') return;
          const tree = editLayerTree(nodes);
          const children = [...tree.children(group.id)];
          // Bottom first, each child goes right below the folder, so they keep their order in its place.
          for (const id of children)
            tree.move(id, { parentId: group.parentId ?? null, anchorId: group.id, side: 'below' });
          tree.remove(group.id);
          next = tree.result();
          // The folder's mask goes with it; its tiles stay in the step, so undo brings it back.
          if (group.mask) removedTiles(group.mask.id, group.mask.tiles, tiles);
          if (active === group.id) active = children.at(-1) ?? '';
          break;
        }
        case 'delete': {
          const roots = outermost(nodes, 'ids' in action ? action.ids : [action.id]);
          const removed = new Set(roots.flatMap((id) => subtreeIds(nodes, id)));
          next = nodes.filter((node) => !removed.has(node.id));
          // A drawing keeps at least one raster layer.
          if (!removed.size || !rasters(next).length) return;
          for (const [layerId, planeTiles] of planes(nodes.filter((node) => removed.has(node.id))))
            removedTiles(layerId, planeTiles, tiles);
          break;
        }
        case 'add-mask': {
          const current = node(action.id);
          if (!current) return;
          if (current.mask) throw new Error('This layer already has a mask.');
          const mask = newMask(allocateId());
          next = nodes.map((node) => (node.id === action.id ? ({ ...node, mask } as DocumentNode) : node));
          active = action.id;
          maskTarget = true;
          break;
        }
        case 'update-mask': {
          const current = node(action.id);
          if (!current?.mask) throw new Error('This layer has no mask.');
          checkMaskPatch(action.patch);
          const mask = { ...current.mask, ...action.patch };
          next = nodes.map((node) => (node.id === action.id ? ({ ...node, mask } as DocumentNode) : node));
          break;
        }
        case 'delete-mask': {
          const current = node(action.id);
          if (!current?.mask) return;
          removedTiles(current.mask.id, current.mask.tiles, tiles);
          next = nodes.map((node) => (node.id === action.id ? withoutMask(node) : node));
          break;
        }
        case 'apply-mask':
          throw new Error('Apply a mask through the runtime, which reads its pixels.');
        case 'add-adjustment':
        case 'adjust':
          throw new Error('Change adjustments through the runtime, which makes their colors.');
      }
      if (next === nodes || sameNodes(next, nodes)) {
        maskTarget = maskBefore;
        active = activeBefore;
        return;
      }
      nodes = next;
      if (!node(active)) active = topLayer();
      if (!node(active)?.mask) maskTarget = false;
      recordChange(before, activeBefore, maskBefore, tiles);
    },
    /**
     * Applies the mask of raster layer `id` as one undoable change: `masked` holds the layer's new pixels for every
     * tile whose pixels the mask changes (`maskPixels`; `undefined` removes the tile), and the mask is removed. The
     * layer stays active and goes back to painting its pixels. Throws for a folder or a layer without a mask.
     */
    applyMask(id: string, masked: ReadonlyMap<string, TileData | undefined>) {
      const layer = node(id);
      if (layer?.kind === 'group' || !layer?.mask) throw new Error('Only a raster layer with a mask can apply it.');
      const before = info(),
        activeBefore = active,
        maskBefore = maskTarget;
      const tiles: TileChange[] = [];
      for (const [key, pixels] of masked) {
        tiles.push({ layerId: id, key, before: layer.tiles.get(key), after: pixels instanceof Uint8Array ? packTile(pixels) : pixels });
      }

      removedTiles(layer.mask.id, layer.mask.tiles, tiles);
      for (const change of tiles) {
        if (change.layerId !== id) continue;
        if (change.after) layer.tiles.set(change.key, change.after);
        else layer.tiles.delete(change.key);
      }

      nodes = nodes.map((node) => (node.id === id ? withoutContent(withoutMask(node)) : node));
      if (active === id) maskTarget = false;
      recordChange(before, activeBefore, maskBefore, tiles);
    },
    /**
     * Adds an adjustment layer named `name`, recoloring what is below through `table`, made of `settings`, and makes it
     * active, as one undo step. It goes to `place`, or to the top of the root, and is clipped to the layer or folder
     * below it with `clipping`.
     */
    addAdjustment(
      { name, settings, table }: { name: string; settings: AdjustmentSettings; table: ColorTable },
      place?: LayerPlace,
      clipping?: boolean
    ) {
      checkCapacity(nodes, 1, 0);
      const before = info(),
        activeBefore = active,
        maskBefore = maskTarget;
      const layer: Layer = {
        ...newLayer(allocateId(), name),
        ...(clipping ? { clipping } : {}),
        adjustment: table,
        adjustmentSettings: settings
      };
      const tree = editLayerTree(nodes);
      tree.insert(layer, place ?? { parentId: null, side: 'above' });
      nodes = tree.result();
      active = layer.id;
      maskTarget = false;
      recordChange(before, activeBefore, maskBefore, []);
    },
    /**
     * Gives adjustment layer `id` the colors `table`, made of `settings`, as one undo step. Throws for a layer that is
     * no adjustment.
     */
    setAdjustment(id: string, settings: AdjustmentSettings, table: ColorTable) {
      const layer = node(id);
      if (!layer || layer.kind === 'group' || !layer.adjustment) throw new Error('Only an adjustment has settings.');
      const before = info();
      nodes = nodes.map((node) =>
        node.id === id ? ({ ...node, adjustment: table, adjustmentSettings: settings } as DocumentNode) : node
      );
      recordChange(before, active, maskTarget, []);
    },
    /**
     * Merges the raster layer `upperId` into the raster layer right below it in the same folder as one undoable
     * change. `merged` holds the lower layer's new pixels for every tile that changes (`mergeTilePixels`; `undefined`
     * removes the tile): every tile the upper layer covers and, when the lower layer has an enabled mask, every tile of
     * the lower layer, since the merge bakes enabled masks into the pixels. Both layers' masks go, enabled or not; their
     * tiles stay in the step for undo. The lower layer keeps its name, visibility and blend mode and becomes active,
     * painting its pixels. Its opacity, Fill and effects are in the merged pixels, so they reset, except that a base
     * merged with a layer that blends as one with it (`blendsWithClipped`) keeps its opacity and Fill. Throws when no raster sibling
     * is right below, as for the bottom layer of a folder or a folder below.
     */
    mergeDown(upperId: string, merged: ReadonlyMap<string, TileData | undefined>) {
      const upper = node(upperId),
        lower = siblingBelow(nodes, upperId);
      if (!upper || upper.kind === 'group' || !lower || lower.kind === 'group' || lower.adjustment)
        throw new Error('There is no layer below to merge into.');
      const keeps = !!upper.clipping && !lower.clipping && blendsWithClipped(lower);
      const before = info(),
        activeBefore = active,
        maskBefore = maskTarget;
      const tiles: TileChange[] = [];
      for (const [key, pixels] of merged) {
        tiles.push({ layerId: lower.id, key, before: lower.tiles.get(key), after: pixels instanceof Uint8Array ? packTile(pixels) : pixels });
      }

      for (const [key, pixels] of upper.tiles) tiles.push({ layerId: upper.id, key, before: pixels, after: undefined });
      if (upper.mask) removedTiles(upper.mask.id, upper.mask.tiles, tiles);
      if (lower.mask) removedTiles(lower.mask.id, lower.mask.tiles, tiles);
      for (const change of tiles) {
        if (change.layerId !== lower.id) continue;
        if (change.after) lower.tiles.set(change.key, change.after);
        else lower.tiles.delete(change.key);
      }

      nodes = nodes
        .filter((node) => node.id !== upperId)
        .map((node) => {
          if (node.id !== lower.id) {
            return node;
          }

          const { fill, effects: _effects, ...kept } = withoutContent(withoutMask(node));
          return (keeps ? { ...kept, ...(fill === undefined ? {} : { fill }) } : { ...kept, opacity: 1 }) as DocumentNode;
        });
      active = lower.id;
      maskTarget = false;
      recordChange(before, activeBefore, maskBefore, tiles);
    },
    /** Restores exact snapshots, avoiding nondeterministic GPU replay during undo.
     * Returns the replaced tiles so pixel caches can reload only those, or undefined when nothing was undone.
     */
    undo(): readonly TileChange[] | undefined {
      const entry = undo.pop();
      if (entry) {
        apply(entry, 'before');
        redo.push(entry);
        advanceLayers();
      }

      return entry?.tiles;
    },
    /**
     * Replaces an interactive edit's latest step, or removes it when the replacement is empty.
     * A rejected replacement preserves the original pixels, selection, history and revision.
     */
    amendLatest(id: number, tiles: TileChange[], layer?: RasterInfo): readonly TileChange[] {
      const entry = undo.at(-1);
      if (!entry || entry.id !== id) {
        throw new Error('The drawing changed while this edit was in progress.');
      }

      const selected = active;
      const paintingMask = maskTarget;
      undo.pop();
      historyBytes -= entry.bytes;
      apply(entry, 'before', false);
      try {
        if (tiles.length) {
          this.commit(tiles, layer);
        } else {
          touchPsdLayers(psdIdentity, entry);
          advanceLayers();
        }
      } catch (error) {
        apply(entry, 'after', false);
        active = selected;
        maskTarget = paintingMask;
        undo.push(entry);
        historyBytes += entry.bytes;
        throw error;
      }

      return entry.tiles;
    },
    /** Id of the latest undoable entry, or `undefined` when there is none. */
    get latestHistoryId(): number | undefined {
      return undo.at(-1)?.id;
    },
    /**
     * The undoable steps, newest first, as read-only views of their tile changes; redo steps are not included. A step
     * that changed only layer properties or order has no changes. Tile data may be paged out: read it through storage.
     */
    undoSteps(): readonly HistoryStep[] {
      return undo.map((entry) => ({ id: entry.id, changes: entry.tiles })).reverse();
    },
    /** Reapplies the same snapshots that were originally committed; returns them like {@link undo}. */
    redo(): readonly TileChange[] | undefined {
      const entry = redo.pop();
      if (entry) {
        apply(entry, 'after');
        undo.push(entry);
        advanceLayers();
      }

      return entry?.tiles;
    },
    /**
     * Copies creation facts and stable layer identities in the document model. Each export adds only current save
     * facts; the flat initializer does not accumulate earlier PSD saved events. Legacy imports get a new identity.
     */
    psdIdentity(): PsdDocumentIdentity {
      for (const layer of rasters(nodes)) {
        if (!Object.hasOwn(psdIdentity.layers, layer.id)) {
          Object.defineProperty(psdIdentity.layers, layer.id, {
            value: { id: psdIdentity.nextLayerId++, time: Date.parse(psdIdentity.creation.when) / 1000 },
            writable: true,
            enumerable: true,
            configurable: true
          });
        }
      }

      return structuredClone(psdIdentity);
    },
    /** The Photoshop document the drawing was opened from, which the nodes' `psd` refers to; none for other drawings. */
    get psdSource(): PsdSource | undefined {
      return psdSource;
    },
    /** Whether layers blend in linear light ("Smooth color") rather than in encoded sRGB, for every blend mode. */
    linearBlending: () => linearBlending,
    /**
     * Makes every layer blend in linear light, as Photoshop's "Blend RGB colors using gamma 1.0", or in encoded sRGB.
     * A setting of the document, saved with it, outside the undo history.
     */
    setLinearBlending(linear: boolean) {
      if (linear !== linearBlending) {
        linearBlending = linear;
        advanceLayers();
      }
    },
    /**
     * Replaces the drawing with `next`, a validated one whose node `selected` becomes active, painting its mask with
     * `paintMask` when it has one, and clears undo history. Missing identity starts new Paint creation facts. Live
     * updates carry only layers and omit `nextFeatures`. Imports supply the complete persisted feature values, and
     * `source` for a drawing whose nodes refer to one. Throws,
     * changing nothing, for a tree `orderLayerTree` refuses, one without a raster layer, a `selected` it does not have,
     * or masks `checkMasks` refuses; puts the nodes in canonical order.
     */
    replace(
      next: readonly DocumentNode[],
      selected: string,
      linear = true,
      identity?: PsdDocumentIdentity,
      paintMask = false,
      nextFeatures?: Readonly<Record<string, unknown>>,
      source?: PsdSource
    ) {
      const ordered = orderLayerTree(next);
      if (!rasters(ordered).length || !ordered.some((node) => node.id === selected)) {
        throw new Error('Invalid layer identifiers.');
      }

      checkMasks(ordered);
      const restoredFeatures = nextFeatures === undefined ? features : snapshotFeatures(nextFeatures);
      const restoredIdentity = identity ? structuredClone(identity) : newPsdIdentity();
      nodes = ordered;
      features = restoredFeatures;
      psdIdentity = restoredIdentity;
      psdSource = source;
      active = selected;
      maskTarget = paintMask && !!node(selected)?.mask;
      linearBlending = linear;
      undo.length = redo.length = 0;
      historyBytes = 0;
      nextHistoryId = baseHistoryId = 0;
      historySource = { id: 0, label: 'Opened document', layers: cloneLayers(rasters(nodes)) };
      advanceLayers();
    },
    /**
     * The session's undo history and Erase to History source, for a document that continues this session elsewhere,
     * such as Paint in a new tab; see `restoreHistory`. Call `persist` first, so that it refers to stored tile versions
     * rather than pixels. Structured-cloneable; shares the immutable tile versions.
     */
    history(): DocumentHistory {
      const copy = (entry: HistoryEntry) => ({ ...entry, tiles: entry.tiles.map((tile) => ({ ...tile })) });
      return {
        checkpoint: new Map(Array.from(planes(nodes), ([id, tiles]) => [id, new Map(tiles)])),
        undo: undo.map(copy),
        redo: redo.map(copy),
        nextId: nextHistoryId,
        baseId: baseHistoryId,
        bytes: historyBytes,
        source: { ...historySource, layers: cloneLayers(historySource.layers) }
      };
    },
    /**
     * Continues the session `history` came from, on the document it ended with, as loaded after `replace`. Throws,
     * changing nothing, when the current layers are not the ones its latest step ended with.
     */
    restoreHistory(next: DocumentHistory) {
      const latest = next.undo.at(-1);
      const ids = (infos: readonly { id: string }[]) => infos.map((layer) => layer.id).join('\n');
      if (
        latest &&
        (ids(latest.after) !== ids(nodes) ||
          ids(latest.after.flatMap((node) => (node.mask ? [node.mask] : []))) !==
            ids(nodes.flatMap((node) => (node.mask ? [node.mask] : []))))
      ) {
        throw new Error('This history belongs to another drawing.');
      }

      if (next.checkpoint && !sameCheckpoint(next.checkpoint, planes(nodes))) {
        throw new Error('This history belongs to another drawing.');
      }

      undo.splice(0, undo.length, ...next.undo);
      redo.splice(0, redo.length, ...next.redo);
      nextHistoryId = next.nextId;
      baseHistoryId = next.baseId;
      historyBytes = next.bytes;
      historySource = { ...next.source, layers: cloneLayers(next.source.layers) };
      advanceLayers();
    }
  };
}

/** Undo history handed from one document to the next of the same session; see `history` of {@link createDocument}. */
export type DocumentHistory = {
  /** Tile versions at handoff, independent of the selected layer. Absent from older handoffs. */
  checkpoint?: Map<string, Map<string, TileData>>;
  /** Undoable steps, oldest first. */
  undo: HistoryEntry[];
  /** Redoable steps, the next one to redo last. */
  redo: HistoryEntry[];
  /** Id of the latest step recorded; the next one gets a higher id. */
  nextId: number;
  /** Id of the state before the oldest undoable step. */
  baseId: number;
  /** Tile bytes the steps hold, counted against the history budget. */
  bytes: number;
  source: HistorySource;
};

/** What strokes and pixel edits change; see `activeTarget` of {@link createDocument}. */
export type ActiveTarget = { type: 'pixels' } | { type: 'mask'; id: string } | { type: 'none' };

/** A drawing holds at most this many raster layers. */
export const MAX_LAYERS = 1000;

function newLayer(id: string, name: string): Layer {
  return { id, name, visible: true, opacity: 1, blend: 'normal', tiles: new Map() };
}

function newGroup(id: string, name: string): LayerGroup {
  return { kind: 'group', id, name, visible: true, opacity: 1, blend: 'pass-through' };
}

/** The raster layers of `nodes`, in their order. */
function rasters<T extends { kind?: string }>(nodes: readonly T[]): Exclude<T, { kind: 'group' }>[] {
  return nodes.filter((node): node is Exclude<T, { kind: 'group' }> => node.kind !== 'group');
}

/** The folders of `nodes`, in their order. */
function folders<T extends { kind?: string }>(nodes: readonly T[]): Extract<T, { kind: 'group' }>[] {
  return nodes.filter((node): node is Extract<T, { kind: 'group' }> => node.kind === 'group');
}

/** A node's properties without its pixels, its mask's without the mask's tiles. */
function nodeInfo(node: DocumentNode): LayerInfo {
  const mask = node.mask && maskInfo(node.mask);
  if (node.kind === 'group') {
    return mask ? { ...node, mask } : { ...node };
  }

  const { tiles: _tiles, ...info } = node;
  return mask ? { ...info, mask } : (info as RasterInfo);
}

/** A mask as the UI state has it: its properties and the number of tiles it stores. */
export type MaskState = MaskInfo & { tileCount: number };

/** A raster as the UI state has it; see {@link nodeState}. */
type RasterState = Omit<RasterInfo, 'kind' | 'mask' | 'adjustment'> & {
  kind: 'raster';
  tileCount: number;
  mask?: MaskState;
  /** The layer is an adjustment, without pixels; its table stays in the engine. */
  isAdjustment?: true;
};

/**
 * A node as the UI state has it: a raster with its `kind` and the number of tiles it paints, or a folder; a mask with
 * its properties and tile count, never its tiles.
 */
function nodeState(node: DocumentNode): RasterState | (Omit<GroupInfo, 'mask'> & { mask?: MaskState }) {
  const mask = node.mask && { ...maskInfo(node.mask), tileCount: node.mask.tiles.size };
  if (node.kind === 'group') {
    return mask ? { ...node, mask } : { ...(node as Omit<LayerGroup, 'mask'>) };
  }

  const { tiles, mask: _mask, adjustment, ...layer } = node;
  return {
    ...layer,
    kind: 'raster' as const,
    tileCount: tiles.size,
    ...(adjustment ? { isAdjustment: true as const } : {}),
    ...(mask ? { mask } : {})
  };
}

/**
 * Nodes for `infos`, each raster keeping the tiles map it has among `current`, or an empty one, and each mask the
 * tiles map of the mask with its id among `current`.
 */
function withTiles(infos: readonly LayerInfo[], current: readonly DocumentNode[]): DocumentNode[] {
  const tiles = planes(current);
  return infos.map((info) => {
    const mask = info.mask && { ...info.mask, tiles: tiles.get(info.mask.id) ?? new Map<string, TileData>() };
    const node = mask ? { ...info, mask } : { ...info };
    return info.kind === 'group'
      ? (node as LayerGroup)
      : ({ ...node, tiles: tiles.get(info.id) ?? new Map<string, TileData>() } as Layer);
  });
}

/**
 * The tile maps of every plane of `nodes` by plane id (see `TileChange`): each raster layer's pixels, and each mask's
 * coverage, a folder's too.
 */
export function planes(nodes: readonly DocumentNode[]): Map<string, Map<string, TileData>> {
  const result = new Map<string, Map<string, TileData>>();
  for (const node of nodes) {
    if (node.kind !== 'group') {
      result.set(node.id, node.tiles);
    }

    if (node.mask) {
      result.set(node.mask.id, node.mask.tiles);
    }
  }

  return result;
}

/** The nodes of `nodes` that have a mask, by mask id. */
export function maskOwners<T extends { mask?: { id: string } }>(
  nodes: readonly T[]
): Map<string, T & { mask: NonNullable<T['mask']> }> {
  const owners = new Map<string, T & { mask: NonNullable<T['mask']> }>();
  for (const node of nodes) {
    if (node.mask) {
      owners.set(node.mask.id, node as T & { mask: NonNullable<T['mask']> });
    }
  }

  return owners;
}

/**
 * Throws, naming the problem, for masks of `nodes` that a drawing cannot hold: an empty id or one that is used twice
 * among the node and mask ids, or an `outside` that is not an integer from 0 to 255.
 */
export function checkMasks(nodes: readonly { id: string; mask?: Pick<MaskInfo, 'id' | 'outside'> }[]) {
  const ids = new Set(nodes.map((node) => node.id));
  for (const node of nodes) {
    if (!node.mask) {
      continue;
    }

    if (!node.mask.id || ids.has(node.mask.id)) {
      throw new Error('Invalid mask identifiers.');
    }

    ids.add(node.mask.id);
    if (!Number.isInteger(node.mask.outside) || node.mask.outside < 0 || node.mask.outside > 255) {
      throw new Error('A mask covers from 0 to 255.');
    }
  }
}

/**
 * A mask tile as a commit stores it: `after` packed (`packMaskTile`), from raw coverage or as it is, or undefined when
 * it is uniformly `outside`, which needs no tile. Throws for RGBA pixels.
 */
function maskTile(after: TileData | undefined, outside: number): TileData | undefined {
  if (!(after instanceof Uint8Array)) {
    return after;
  }

  if (after.byteLength === MASK_TILE_PIXELS) {
    return coverageTile(after, outside);
  }

  if (!isMaskTile(after)) {
    throw new Error('A mask tile holds one byte per pixel.');
  }

  return coverageTile(unpackMaskTile(after), outside) && after;
}

/** Appends, to `changes`, the removal of every tile of plane `layerId`, so undo can bring them back. */
function removedTiles(layerId: string, tiles: ReadonlyMap<string, TileData>, changes: TileChange[]) {
  for (const [key, before] of tiles) {
    changes.push({ layerId, key, before, after: undefined });
  }
}

/** `node` once its pixels are its own: no longer text, a smart object, a shape or a fill. */
function withoutContent<T extends LayerInfo | DocumentNode>(node: T): T {
  if (!node.psd?.content || node.psd.content === 'adjustment') {
    return node;
  }

  const { content: _content, ...psd } = node.psd;
  return { ...node, psd };
}

/** `node` without its mask. */
function withoutMask(node: DocumentNode): DocumentNode {
  const { mask: _mask, ...rest } = node;
  return rest as DocumentNode;
}

/** Throws for a mask patch with other than boolean values. */
function checkMaskPatch(patch: MaskPatch) {
  for (const key of ['enabled', 'linked', 'inverted'] as const) {
    if (patch[key] !== undefined && typeof patch[key] !== 'boolean') {
      throw new Error(`A mask is ${key} or not.`);
    }
  }
}

/** Whether node `id` of `nodes` shows: it and every folder it is in are visible. */
export function nodeShows(nodes: readonly DocumentNode[], id: string): boolean {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (let current = byId.get(id); current; current = current.parentId ? byId.get(current.parentId) : undefined) {
    if (!current.visible) {
      return false;
    }
  }

  return byId.has(id);
}

/** A node's properties as text, to compare them. Tables are immutable and belong to one record, so their sizes do. */
function infoKey(info: LayerInfo | undefined) {
  return JSON.stringify(info, (_key, value: unknown) => (value instanceof Uint8Array ? value.length : value));
}

/** Whether two node lists have the same nodes, order and properties; tiles are not compared. */
function sameNodes(a: readonly DocumentNode[], b: readonly DocumentNode[]) {
  return (
    a.length === b.length &&
    a.every((node, index) => infoKey(nodeInfo(node)) === infoKey(nodeInfo(b[index]!)))
  );
}

/**
 * The ids among `ids` that the drawing has and that are not inside another of them, bottom first. In canonical order
 * subtrees do not interleave, so the order of the nodes themselves is their order on the canvas.
 */
function outermost(nodes: readonly DocumentNode[], ids: readonly string[]): string[] {
  const wanted = new Set(ids);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const inside = (node: DocumentNode) => {
    for (let parent = node.parentId; parent !== undefined; parent = byId.get(parent)?.parentId) {
      if (wanted.has(parent)) {
        return true;
      }
    }

    return false;
  };
  return nodes.filter((node) => wanted.has(node.id) && !inside(node)).map((node) => node.id);
}

/** Throws when adding `layers` raster layers and `groups` folders would exceed the drawing's limits. */
function checkCapacity(nodes: readonly DocumentNode[], layers: number, groups: number) {
  if (layers && rasters(nodes).length + layers > MAX_LAYERS) {
    throw new Error(`A drawing can contain at most ${MAX_LAYERS} layers.`);
  }

  if (groups && folders(nodes).length + groups > MAX_FOLDERS) {
    throw new Error(`A drawing can contain at most ${MAX_FOLDERS} folders.`);
  }
}

/**
 * Throws for a patch node `node` cannot take: an opacity outside 0–1, Pass Through on a raster layer, or clipping or
 * alpha lock on a folder.
 */
function checkPatch(node: DocumentNode, patch: Extract<LayerAction, { type: 'update' }>['patch']) {
  if (patch.opacity !== undefined && !(patch.opacity >= 0 && patch.opacity <= 1)) {
    throw new Error('Opacity runs from 0 to 1.');
  }

  if (patch.fill !== undefined && !(patch.fill >= 0 && patch.fill <= 1)) {
    throw new Error('Fill runs from 0 to 1.');
  }

  if (node.kind !== 'group') {
    if (patch.blend === 'pass-through') {
      throw new Error('Only a folder can be Pass Through.');
    }

    if (patch.effects?.length && node.adjustment) {
      throw new Error('An adjustment has no pixels for effects to follow.');
    }

    return;
  }

  if (patch.clipping || patch.alphaLock) {
    throw new Error('A folder cannot be clipped or alpha-locked: it has no pixels of its own.');
  }
}
/** Starts a Paint identity, independently of future save events and imported PSD provenance. */
function newPsdIdentity(): PsdDocumentIdentity {
  const uuid = crypto.randomUUID();
  return {
    creation: {
      originalDocumentId: `xmp.did:${uuid}`,
      instanceId: `xmp.iid:${uuid}`,
      when: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
      creatorTool: 'Paint'
    },
    nextLayerId: 2,
    layers: {}
  };
}

/** Compares the versions actually saved, including tiles restored by undo. */
function sameCheckpoint(expected: Map<string, Map<string, TileData>>, current: Map<string, Map<string, TileData>>) {
  if (expected.size !== current.size) {
    return false;
  }

  for (const [id, versions] of expected) {
    const tiles = current.get(id);
    if (!tiles || tiles.size !== versions.size) {
      return false;
    }

    for (const [key, version] of versions) {
      const actual = tiles.get(key);
      if (actual === version) {
        continue;
      }

      if (actual instanceof Uint8Array && version instanceof Uint8Array) {
        if (actual.length !== version.length || !actual.every((byte, index) => byte === version[index])) {
          return false;
        }
      } else if (!actual || actual instanceof Uint8Array || version instanceof Uint8Array || actual.storageId !== version.storageId) {
        return false;
      }
    }
  }

  return true;
}

function tileBytes(changes: TileChange[]): number {
  return changes.reduce((n, c) => n + (c.before?.byteLength ?? 0) + (c.after?.byteLength ?? 0), 0);
}
const HISTORY_BYTES = 64 * 1024 * 1024;
/** Budget counts stored tile bytes, not the empty area covered by a sparse stroke. */
export const MAX_DOCUMENT_BYTES = 256 * 1024 * 1024;
/** Separate metadata bound; spatial coordinates remain unrestricted. */
export const MAX_DOCUMENT_TILES = 65_536;

/** Session-only history source. Maps share immutable tile versions; they never alias live layer maps. */
export type HistorySource = { id: number; label: string; layers: Layer[] };

/** Copies of `layers` with their own tile maps; masks are left out, as the history source reads pixels only. */
function cloneLayers(layers: readonly Layer[]): Layer[] {
  return layers.map(({ mask: _mask, ...layer }) => ({ ...layer, tiles: new Map(layer.tiles) }));
}

/**
 * Records actual edit clocks only for raster layers whose metadata or committed pixels changed, including undo/redo;
 * folders are not PSD layers of their own (see `writePsdFile`).
 */
function touchPsdLayers(identity: PsdDocumentIdentity, entry: Pick<HistoryEntry, 'before' | 'after' | 'tiles'>) {
  // A raster's mask is part of the PSD layer it is written as; a folder's mask belongs to no layer of its own.
  const masks = maskOwners([...entry.before, ...entry.after]);
  const changed = new Set(
    entry.tiles.flatMap(({ layerId }) => {
      const owner = masks.get(layerId);
      return owner ? (owner.kind === 'group' ? [] : [owner.id]) : [layerId];
    })
  );
  const before = new Map(entry.before.map((layer) => [layer.id, layer]));
  for (const layer of rasters(entry.after)) {
    if (infoKey(before.get(layer.id)) !== infoKey(layer)) {
      changed.add(layer.id);
    }
  }

  const time = Date.now() / 1000;
  for (const id of changed) {
    const allocated = Object.hasOwn(identity.layers, id) ? identity.layers[id]!.id : identity.nextLayerId++;
    Object.defineProperty(identity.layers, id, {
      value: { id: allocated, time },
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
}

/** The raster layers whose pixels the Erase to History source keeps: the drawing's own, with their own properties. */
function historyLayers(nodes: readonly DocumentNode[]): Layer[] {
  return rasters(nodes);
}

/**
 * Applies one retained history delta to private snapshot maps, including deleted/recreated layers. Keeps raster
 * layers only: the source is read for pixels, by layer id.
 */
function projectHistory(layers: Layer[], entry: HistoryEntry, direction: 'before' | 'after'): Layer[] {
  const old = new Map(layers.map((layer) => [layer.id, layer]));
  const next = rasters(entry[direction]).map(({ mask: _mask, ...info }) => ({
    ...info,
    tiles: old.get(info.id)?.tiles ?? new Map<string, TileData>()
  }));
  for (const change of entry.tiles) {
    const layer = next.find((layer) => layer.id === change.layerId);
    const pixels = change[direction];
    if (pixels) layer?.tiles.set(change.key, pixels);
    else layer?.tiles.delete(change.key);
  }
  return next;
}
