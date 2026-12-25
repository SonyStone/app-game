import type { HistoryStep, Layer, LayerMask, RasterInfo, TileChange } from '../document';
import type { FloatingPixels } from '../gpu/floatingPixels';
import type { ResampleTiles } from '../gpu/resampleTiles';
import type { ShownLayer } from '../layerTree';
import type { PreviewModal } from '../operations/modalPolicy';
import type { SelectionMask } from '../selectionMask';
import type { TileData } from '../tilePixels';
import type { PreparedOverview, prepareLayerOverview } from '../virtualPages';

/**
 * Defines a feature module's pixel edit, such as a bucket fill or a placed image: it reads the document and returns
 * the tile changes, and the runtime commits them as one undo step, updates the renderer and saves. Commands arrive as
 * `{ type: 'edit', edit: id, command, requestId? }`; the edit ends the stroke in progress first. A thrown error leaves
 * the document unchanged; it is reported as an error event, or with `requestId` in the `edited` reply, which also
 * carries the result's `reply`. A new edit needs no change to the runtime or its protocol.
 *
 * Interactive edits keep data between commands in `context.state`. They can update their own undo step with `amend`,
 * so the finished edit is one undo step however often it changed, or, like a transform, show their progress with
 * `context.floating` and commit only the result. An edit that changes pixels in place, such as returning part of a
 * layer to an earlier state, shows its progress with `context.preview` and reads past states from `context.history`.
 *
 * Edits run in the engine's realm, a worker or the main thread, so they must not use the DOM.
 */
export function defineDocumentEdit<const Id extends string, Command>(definition: {
  id: Id;
  /** Identifies a modal preview owner or an outline-only selection change. */
  modal?: DocumentEdit['modal'];
  /** Validates the untrusted command payload. */
  parse: (input: unknown) => Command;
  /** Computes the edit. Return no changes to leave the document and its history unchanged. */
  run: (context: DocumentEditContext, command: Command) => Promise<DocumentEditResult>;
}) {
  if (!definition.id.trim()) throw new Error('A document edit needs a nonempty ID.');
  const edit: DocumentEdit = {
    id: definition.id,
    modal: definition.modal,
    run: (context, command) => definition.run(context, definition.parse(command))
  };

  return {
    ...edit,
    id: definition.id,
    /** A command for this edit, validated before it is sent; with `requestId`, the engine replies with `edited`. */
    command(command: Command, requestId?: string) {
      return {
        type: 'edit' as const,
        edit: definition.id,
        command: definition.parse(command),
        ...(requestId === undefined ? {} : { requestId })
      };
    }
  };
}

/**
 * The active layer of `context`, for an edit that changes or reads its pixels. Throws, asking the user to select a
 * layer, while a folder is active: a folder has no pixels of its own; and while a mask is the paint target, which an
 * edit that reads this changes nothing of (an edit that can change a mask reads `context.mask` first).
 */
export function editedLayer(context: Pick<DocumentEditContext, 'active' | 'mask'>): Layer {
  if (context.mask) {
    throw new Error('This tool cannot change a mask yet. Tap the layer’s pixels to use it.');
  }

  if (!context.active) {
    throw new Error('Select a layer with pixels: folders and adjustments have none of their own to edit.');
  }

  return context.active;
}

/** What an edit reads: the document's layers and a reader for their tiles. */
export type DocumentEditContext = {
  /** Supplies the ID of a new layer created by this edit. */
  allocateId?: () => string;
  /**
   * Current raster layers, bottom to top, as they show on the canvas (see `createDocument`'s `layers`), with the
   * folders around them that composite on their own; `composeStack` composites them. Tiles are immutable; replace
   * them through the returned changes.
   */
  layers: readonly ShownLayer[];
  /**
   * The selected layer, among `layers`; undefined while a folder is selected, which has no pixels: an edit that
   * changes or reads the active layer's pixels then throws, telling the user to select a layer.
   */
  active: Layer | undefined;
  /**
   * The active node's mask while it is the paint target, with its stored coverage tiles; see `LayerMask`. An edit that
   * paints writes the mask's coverage then, through changes whose `layerId` is the mask's id; one that cannot change a
   * mask refuses, as `editedLayer` does for it.
   */
  mask?: LayerMask;
  /**
   * The effective coverage an edit paints into `mask`: 255 for Reveal, 0 for Hide (the runtime's `mask-paint`
   * setting); 255 when absent.
   */
  maskGoal?: number;
  /** Unpacked premultiplied sRGB RGBA8 pixels of a tile, reading paged-out tiles from storage. */
  readTile: (pixels: TileData) => Promise<Uint8Array>;
  /** The stored coverage of `mask` at tile `key`, one byte per pixel, `outside` where it has no tile. */
  readCoverage: (mask: LayerMask, key: string) => Promise<Uint8Array>;
  /** Whether the document blends its layers in linear light; see `mergeTilePixels`. */
  linearBlending: boolean;
  /**
   * The selection when the edit runs; edits that paint stay inside it in proportion to its coverage, as brushes do.
   * Nothing selected leaves the whole canvas to the edit.
   */
  selection: SelectionMask;
  /**
   * This edit's data kept between its commands, for example the pixels a transform started from. It lasts while the
   * runtime runs and is cleared when a document is imported.
   */
  state: { get: () => unknown; set: (value: unknown) => void };
  /**
   * Pixels lifted off a layer and shown moved while the edit is in progress, drawn by the renderer each frame; see
   * `FloatingPixels`. They never enter the document, its history or saved files, so the edit commits its result
   * itself. Importing a document clears them.
   */
  floating: {
    /** Optional GPU acceleration for full-resolution affine and warped results. */
    resampleTiles?: ResampleTiles;
    /** Can precompute the coarse image for a whole-layer replacement without changing visible pixels. */
    prepareOverview?: typeof prepareLayerOverview;
    /** Shows lifted pixels, replacing any shown before, and redraws. */
    show(pixels: FloatingPixels): void;
    /**
     * Moves the shown pixels and redraws. A warp bends them instead of the matrix.
     * When supplied, the returned predicate stays true only while this placement and renderer are current.
     */
    move(
      matrix: FloatingPixels['matrix'],
      interpolation: FloatingPixels['interpolation'],
      warp?: FloatingPixels['warp']
    ): void | (() => boolean);
    /**
     * Stops showing the pixels once this command's changes are committed. Draws pending moves first, and with
     * changes keeps that frame on screen until the changed pixels have loaded, so they replace the floating pixels
     * without a blurred interim.
     */
    clear(): Promise<void>;
  };
  /**
   * The undoable steps, newest first, with their tile changes; see `HistoryStep`. Read their pixels with `readTile`.
   * Read only: an edit changes the document through its result. Unlike `selectHistorySource`, which picks the state
   * Erase to History paints from for the whole editor, reading it changes nothing.
   */
  history: readonly HistoryStep[];
  /**
   * Identifies the current layer state, including changes outside undo history such as choosing a layer or changing
   * Smooth color. Changes to persisted features such as symmetry and frames leave this revision alone.
   */
  revision: number;
  /**
   * Tiles shown in place of a layer's own while the edit is in progress, such as a layer part returned to an earlier
   * state. They replace the layer's pixels, transparent ones included, which `floating` cannot: its cut-out removes the
   * layer only where the floating pixels have alpha, so a transparent past would not hide the current paint. Display
   * only: they never enter the document, its history, autosaves or exports, and tools that read the document see its
   * own pixels.
   *
   * The preview describes the layer state it was made for. The runtime drops it when `revision` changes outside
   * this edit or before a stroke begins. An edit whose session lives in its preview should end the session then too.
   * A replacement renderer shows it again.
   */
  preview: {
    /** Shows `tiles` instead of the same tiles of their layers, replacing any shown before, and redraws. */
    show(tiles: readonly PreviewTile[]): void;
    /** Stops showing the preview; committed changes of the same command replace it without a blank interim. */
    clear(): void;
  };
};

/** A tile shown by `DocumentEditContext.preview`: unpacked RGBA8 pixels, or `undefined` for a transparent tile. */
export type PreviewTile = { layerId: string; key: string; pixels: Uint8Array | undefined };

/**
 * The changes of an edit. `layer` adds a new layer right above the active one, or the active folder, in the same folder,
 * and selects it; changes may then refer to its
 * id. A change's `after` holds unpacked RGBA8 pixels, or `undefined` to clear the tile. `selection` replaces the
 * selection, as selection tools and a transform of selected pixels do; it is not part of the undo step.
 *
 * `amend` replaces the undo step that this edit's previous command committed, which must still be the latest one:
 * that step is reverted first, so `before` of the changes is the state before it, and no changes remove the step.
 * `reply` is sent back to a command that carried a `requestId`.
 */
export type DocumentEditResult = {
  changes: TileChange[];
  /** Optional coarse image. The runtime checks every tile identity before using it. */
  overview?: PreparedOverview;
  layer?: RasterInfo;
  amend?: boolean;
  /** A successful no-op, such as confirming an unchanged preview. Ignored if the edit actually changed anything. */
  noopReason?: string;
  reply?: unknown;
  selection?: SelectionMask;
};

/** A document edit as the runtime sees it, with an untyped command; see {@link defineDocumentEdit}. */
export type DocumentEdit = {
  /** Identifies a modal preview owner or an outline-only selection change. */
  modal?: PreviewModal | 'selection-outline';
  id: string;
  run: (context: DocumentEditContext, command: unknown) => Promise<DocumentEditResult>;
};
