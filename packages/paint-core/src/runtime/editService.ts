import { errorMessage } from '@app-game/solid-gpu/errors';
import { attempt } from '../asyncResult';
import type { PaintRenderer } from '../composition/contracts';
import type { PreviewTile } from '../composition/documentEdit';
import type { Layer, TileChange } from '../document';
import type { FloatingPixels } from '../gpu/floatingPixels';
import { coverageReader } from '../layerMask';
import { appliedMaskTiles, mergeDownTiles } from '../layerMerge';
import { siblingBelow } from '../layerTree';
import {
  documentOperationDefinition, documentOperationSchema, documentOperations, type OperationSettlement
} from '../operations/documentOperations';
import { commandModalOperation, modalEditPolicy, type EditInterrupt } from '../operations/modalPolicy';
import type { SelectionMask } from '../selectionMask';
import { unpackTile, type TileData } from '../tilePixels';
import type { Command, RuntimeContext } from './context';
import { dirtyDocumentLayers } from './receiptDocument';
import type { createStorageService } from './storageService';
import type { EditTransaction } from './transactions';
import type { createViewportService } from './viewportService';

type EditDependencies = {
  viewport: Pick<ReturnType<typeof createViewportService>,
    'renderer' | 'lost' | 'draw' | 'scheduleDraw' | 'redraw' | 'maskPaint' | 'showMaskOverlay' | 'syncBlending' | 'status'>;
  storage: Pick<ReturnType<typeof createStorageService>, 'requireStore' | 'changed' | 'loadTile' | 'stage'>;
  selection: () => SelectionMask;
  changeSelection: (mask: SelectionMask) => void;
};

/** Runs document edits and owns their interactive state, floating pixels and tile previews. */
export function createEditService(
  { document, modules, post, transactions, allocateId }: RuntimeContext,
  { viewport, storage, selection, changeSelection }: EditDependencies
) {
  const { loadTile, changed } = storage;
  const { draw, scheduleDraw } = viewport;
  /** Read by storage at collection time, after any writes already queued. */
  const stagedLayerTiles = new Set<TileData>();

  /** Data that each document edit keeps between its commands; see `DocumentEditContext.state`. */
  const editStates = new Map<string, unknown>();
  /** The edit whose command committed the latest undo step, which its next command may amend. */
  let lastEdit: { edit: string; historyId: number } | undefined;
  /** Pixels an edit in progress shows moved; a replacement renderer shows them again. */
  let floating: FloatingPixels | undefined;
  /**
   * Tiles an edit in progress shows in place of the layers' own, by `previewId`, and the document revision they were
   * made for; see `DocumentEditContext.preview`. A replacement renderer shows them again.
   */
  let tilePreview: { tiles: Map<string, PreviewTile>; revision: number } | undefined;
  /** Exports draw the document's own tiles while this is set; see `withoutPreview`. */
  let previewHidden = false;
  /** The latest `shownLayers` result and what it was made from. */
  let shown: { layers: Layer[]; revision: number; preview: typeof tilePreview; result: Layer[] } | undefined;

  return {
    operate, edit, undoRedo, layer, setHistorySource, setBlending, reset, attach, shownLayers, dropStalePreview,
    withoutPreview,
    /** Versions staged by a layer edit are live until its command finishes. */
    stagedTiles: () => stagedLayerTiles.values()
  };

  /** Reattaches floating pixels after renderer recovery. */
  function attach(renderer: PaintRenderer) {
    renderer.setFloating(floating);
  }

  /** Discards interaction state from the previous drawing after a successful replacement. */
  function reset() {
    editStates.clear();
    lastEdit = undefined;
    floating = undefined;
    viewport.renderer?.setFloating(undefined);
    tilePreview = undefined;
  }

  /** A preview is readable only at the revision it was made for. */
  function dropStalePreview() {
    if (tilePreview && tilePreview.revision !== document.revision) {
      return transactions.interrupt('stale-preview');
    }
  }

  async function edit(command: Command<'edit'>) {
    const result = await attempt(() =>
      transactions.run('edit', (op) => runEdit(command, op), command.requestId, 'rollback'));
    if (command.requestId !== undefined) {
      const previewOpId = result.ok ? result.value.previewOpId : undefined;
      post({
        type: 'edited',
        requestId: command.requestId,
        result: result.ok ? { ok: true, value: result.value.reply } : { ok: false, error: result.error.message },
        ...(previewOpId === undefined ? {} : { previewOpId })
      });
    } else if (!result.ok) {
      throw result.error;
    }
  }

  /** Applies one correlated operation and replies after its mutation and state publication. */
  async function operate({ operation: input, requestId }: Command<'operation'>) {
    let committed = false;
    const markCommitted = () => { committed = true; };
    let outcome: OperationSettlement;
    try {
      outcome = await runOperation();
    } catch (cause) {
      post({
        type: 'operated',
        requestId,
        result: {
          ok: true,
          value: committed ? { status: 'committed' } : { status: 'rolled-back', reason: errorMessage(cause) }
        }
      });
      throw cause;
    }

    post({ type: 'operated', requestId, result: { ok: true, value: outcome } });

    async function runOperation(): Promise<OperationSettlement> {
      const parsed = documentOperationSchema.safeParse(input);
      if (!parsed.success) {
        return {
          status: 'refused', code: 'invalid-params', reason: parsed.error.issues[0]?.message ?? 'Invalid parameters.'
        };
      }

      const operation = parsed.data;
      const modal = modalEditPolicy(documentOperationDefinition(operation), new Set([transactions.modal]));
      if (modal.action === 'cancel') {
        await transactions.interrupt('undo', undefined, requestId);
        return { status: 'rolled-back', reason: modal.reason, canceledModal: true };
      }

      if (modal.action === 'refuse') {
        return { status: 'refused', code: 'modal', reason: modal.reason };
      }

      if (operation.id === documentOperations.undo.id) {
        return transactions.run('history', (op) => changeHistory('undo', op, markCommitted), requestId);
      }

      const action = operation.id === documentOperations.layer.id
        ? operation.params
        : { type: 'update', id: operation.params.id, patch: { opacity: operation.params.opacity } } as const;

      return transactions.run('layer', (op) => changeLayer({ type: 'layer', action }, op, markCommitted), requestId);
    }
  }

  async function undoRedo(command: Command<'undo' | 'redo'>) {
    const modal = modalEditPolicy(commandModalOperation(command.type), new Set([transactions.modal]));
    if (modal.action === 'cancel') {
      await transactions.interrupt(command.type);
      return;
    }

    if (modal.action === 'refuse') {
      throw new Error(modal.reason);
    }

    await transactions.run('history', (op) => changeHistory(command.type, op));
  }

  async function changeHistory(
    type: 'undo' | 'redo', op: EditTransaction, markCommitted?: () => void
  ): Promise<OperationSettlement> {
    const unchanged = { status: 'noop', reason: type === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.' } as const;
    // With an empty stack, undo and redo still cancel an active stroke but leave a non-modal edit preview alone.
    const { canUndo, canRedo } = document.state();
    if (!(type === 'undo' ? canUndo : canRedo)) {
      if (transactions.current('stroke')) {
        await transactions.interrupt(type);
      }

      skipUnchanged(op);
      return unchanged;
    }

    await transactions.interrupt(type);
    const before = document.nodes;
    const restored = type === 'undo' ? document.undo() : document.redo();
    if (!restored) {
      skipUnchanged(op);
      return unchanged;
    }

    markCommitted?.();
    op.complete('committed', dirtyDocumentLayers(before, document.nodes, restored));
    changed();
    viewport.renderer?.restore(restored, document.layers);
    await viewport.renderer?.prepareOverview(document.layers);
    return { status: 'committed' };
  }

  function setHistorySource(command: Command<'history-source'>) {
    return transactions.run('history', async (op) => {
      // An unchanged source leaves an open preview alone.
      if (command.id === document.historySourceSnapshot().id) {
        skipUnchanged(op);
        return;
      }

      await transactions.interrupt('history-source');
      const before = document.revision;
      document.selectHistorySource(command.id);
      if (document.revision === before) {
        skipUnchanged(op);
        return;
      }

      op.complete('committed');
      viewport.status();
    });
  }

  function setBlending(command: Command<'blending'>) {
    return transactions.run('edit', async (op) => {
      if (command.linear === document.linearBlending()) {
        skipUnchanged(op);
        return;
      }

      await transactions.interrupt('blending');
      const before = document.revision;
      document.setLinearBlending(command.linear);
      if (document.revision === before) {
        skipUnchanged(op);
        return;
      }

      op.complete('committed');
      viewport.syncBlending();
      changed();
    });
  }

  async function layer(command: Command<'layer'>) {
    await transactions.run('layer', (op) => changeLayer(command, op));
  }

  async function changeLayer(
    command: Command<'layer'>, op: EditTransaction, markCommitted?: () => void
  ): Promise<OperationSettlement> {
    const { action } = command;
    const targets = 'id' in action ? [action.id] : 'ids' in action ? action.ids : [];
    const place = action.type === 'relocate' ? action : 'place' in action ? action.place : undefined;
    const missing = [...targets, place?.parentId, place?.anchorId].find((id) =>
      id != null && !document.nodes.some((node) => node.id === id)
    );
    if (missing !== undefined) {
      skipUnchanged(op);
      return { status: 'refused', code: 'missing-target', reason: `Layer ${missing} does not exist.` };
    }

    if (action.type === 'update' || action.type === 'update-mask') {
      const node = document.nodes.find(({ id }) => id === action.id);
      const target = action.type === 'update' ? node : node?.mask;
      if (target && Object.entries(action.patch).every(([key, value]) => Reflect.get(target, key) === value)) {
        skipUnchanged(op);
        return { status: 'noop', reason: 'The layer already has those values.' };
      }
    }

    await transactions.interrupt('layer');
    const revision = document.revision;
    const previousNodes = document.nodes;
    const before = document.layers.map((layer) => layer.id);
    let merged: TileChange[] | undefined;
    try {
      if (command.action.type === 'merge-down') {
        merged = await mergeDown(command.action.id);
      } else if (command.action.type === 'apply-mask') {
        merged = await applyMask(command.action.id);
      }
    } finally {
      stagedLayerTiles.clear();
    }
    if (command.action.type !== 'merge-down' && command.action.type !== 'apply-mask') {
      document.changeLayer(command.action);
    }
    if (document.revision === revision) {
      skipUnchanged(op);
      return { status: 'noop', reason: 'The layer edit changed nothing.' };
    }

    markCommitted?.();
    // The preview's rollback receipt precedes the layer change's, at the revision that invalidated it.
    try {
      await transactions.interrupt('layer-changed');
    } finally {
      op.complete('committed', dirtyDocumentLayers(previousNodes, document.nodes, merged));
      changed();
    }

    // A new mask is painted at once, with its red overlay.
    if (command.action.type === 'add-mask') {
      viewport.showMaskOverlay();
    }
    // Selection changes no pixels or composition, but may change the mask the overlay shows. Other actions
    // recomposite; only a deleted layer's resident tiles are released, and every other layer's GPU cache
    // survives.
    if (command.action.type !== 'select' && viewport.renderer) {
      const kept = new Set(document.layers.map((layer) => layer.id));
      for (const id of before) {
        if (!kept.has(id)) {
          viewport.renderer.releaseLayer(id);
        }
      }
      if (merged) {
        viewport.renderer.restore(merged, document.layers);
      }
      viewport.renderer.recomposite();
      await viewport.renderer.prepareOverview(document.layers);
    }

    return { status: 'committed' };
  }

  /**
   * A command that changed nothing emits no receipt, but still answers with a `state` event as every document command
   * did before receipts existed: callers and verifications wait for it.
   */
  function skipUnchanged(op: EditTransaction) {
    op.skip();
    viewport.status();
  }

  /** Runs a module edit and returns its reply and surviving preview ID. */
  async function runEdit(command: Command<'edit'>, op: EditTransaction) {
    const edit = modules.edits.find((candidate) => candidate.id === command.edit);
    if (!edit) {
      throw new Error(`Document edit "${command.edit}" is not installed.`);
    }

    const interaction = transactions.current('edit', edit.id);
    if (command.previewOpId !== undefined && command.previewOpId !== interaction?.opId) {
      op.skip();
      return { reply: undefined, previewOpId: undefined };
    }

    const { id: owner, modal } = edit;
    const boundary = modal === 'selection-outline' ? modal : 'edit';
    const keepsTransform = boundary === 'selection-outline' && transactions.modal === 'transform';
    await transactions.interrupt(boundary, edit.id);
    if (viewport.lost || !viewport.renderer) {
      throw new Error('Restore the renderer before editing the drawing.');
    }
    const before = document.nodes;
    const revision = document.revision;
    /** The edit asked to stop showing its floating pixels once its changes are committed. */
    let clearFloating = false;
    /** The edit showed a preview, or asked to stop showing it once its changes are committed. */
    let showedPreview = false,
      clearPreview = false;
    const hideFloating = (hold: boolean) => {
      if (!clearFloating || !floating) {
        return;
      }
      floating = undefined;
      viewport.renderer?.setFloating(undefined);
      if (hold) {
        viewport.renderer?.holdPresented();
      }
      scheduleDraw();
    };
    let reverted: readonly TileChange[] = [];
    let editState = editStates.get(edit.id);
    let result: Awaited<ReturnType<typeof edit.run>>;
    try {
      result = await edit.run(
        {
          allocateId,
          layers: document.layers,
          active: document.activeLayer,
          mask: document.activeMask,
          maskGoal: viewport.maskPaint === 'reveal' ? 255 : 0,
          readTile: async (pixels) =>
            unpackTile(pixels instanceof Uint8Array ? pixels : await storage.requireStore().read(pixels)),
          readCoverage: coverageReader(loadTile),
          linearBlending: document.linearBlending(),
          selection: selection(),
          state: { get: () => editState, set: (value) => { editState = value; } },
          floating: {
            show(pixels) {
              floating = { ...pixels };
              viewport.renderer?.setFloating(floating);
              scheduleDraw();
            },
            move(matrix, interpolation, warp) {
              if (!floating) {
                return;
              }
              floating = { ...floating, matrix, interpolation, warp };
              viewport.renderer?.moveFloating(matrix, interpolation, warp);
              scheduleDraw();
            },
            async clear() {
              // The frame kept on screen until the result has loaded shows the latest move.
              if (floating && viewport.redraw) {
                await draw();
              }
              clearFloating = true;
            }
          },
          history: document.undoSteps(),
          revision: document.revision,
          preview: {
            show(tiles) {
              const previous = tilePreview?.tiles ?? new Map<string, PreviewTile>();
              const next = new Map(tiles.map((tile) => [previewId(tile), { ...tile }]));
              tilePreview = { tiles: next, revision: document.revision };
              showedPreview = true;
              clearPreview = false;
              // Only tiles whose shown pixels changed reload.
              const changed = [
                ...[...next].filter(([id, tile]) => previous.get(id)?.pixels !== tile.pixels || !previous.has(id)),
                ...[...previous].filter(([id]) => !next.has(id))
              ].map(([, tile]) => previewChange(tile));
              viewport.renderer?.restore(changed, document.layers);
              scheduleDraw();
            },
            clear() {
              clearPreview = true;
            }
          }
        },
        command.command
      );

      if (result.amend) {
        if (lastEdit?.edit !== edit.id) {
          throw new Error('The drawing changed while this edit was in progress.');
        }

        reverted = document.amendLatest(lastEdit.historyId, result.changes, result.layer);
      } else if (result.changes.length || result.layer) {
        document.commit(result.changes, result.layer);
      }
      editStates.set(edit.id, editState);
    } catch (error) {
      // A failed result leaves the document unchanged; floating pixels must not stay on screen for it.
      hideFloating(false);
      if (clearPreview) {
        dropPreview();
      }
      if (!interaction && !keepsTransform && (tilePreview || floating)) {
        rollbackPreview(edit.id);
      }
      if (interaction && !tilePreview && !floating) {
        interaction.complete('rolled-back', [], 'edit-failed');
      }
      throw error;
    }

    /** The tiles of a preview the edit stopped showing, which reload with the committed changes. */
    const previewed = clearPreview && tilePreview ? [...tilePreview.tiles.values()].map(previewChange) : [];
    if (clearPreview) {
      tilePreview = undefined;
    }

    if (result.changes.length) {
      lastEdit = { edit: edit.id, historyId: document.latestHistoryId! };
    } else if (result.amend) {
      lastEdit = undefined;
    }

    const restored = [...reverted, ...result.changes];
    const committed = document.revision !== revision;
    const previewRemaining = !keepsTransform && ((floating && !clearFloating) || tilePreview);
    // A commit can replace an existing preview. Bind its successor before publishing the predecessor's receipt.
    if (committed && interaction && previewRemaining) {
      activatePreview(transactions.start('edit', command.requestId, 'rollback'), interaction);
    }
    if (committed) {
      const dirty = dirtyDocumentLayers(before, document.nodes, restored);
      (interaction ?? op).complete('committed', dirty, undefined, command.requestId);
      if (interaction) {
        op.skip();
      }
    }

    // A preview shown by a command that also committed describes the document after its changes.
    if (showedPreview && tilePreview) {
      tilePreview.revision = document.revision;
    }

    if (previewRemaining && !interaction) {
      activatePreview(committed ? transactions.start('edit', command.requestId, 'rollback') : op);
    } else if (!previewRemaining && interaction && !committed) {
      interaction.complete('rolled-back', [], 'preview-cleared', command.requestId);
    }

    try {
      if (committed) {
        changed();
      }

      if (committed || previewed.length) {
        viewport.renderer.restore([...restored, ...previewed], document.layers);
      }

      if (committed) {
        await viewport.renderer.prepareOverview(document.layers);
      } else if (previewed.length) {
        scheduleDraw();
      }

      // After `restore`, which drops held frames: the presented frame stays until the result has loaded.
      hideFloating(restored.length > 0);
      if (previewed.length && restored.length) {
        viewport.renderer.holdPresented();
      }

      if (result.selection) {
        changeSelection(result.selection);
      }
    } catch (error) {
      hideFloating(false);
      const preview = transactions.current('edit', edit.id);
      if (preview) {
        try {
          rollbackPreview(edit.id);
        } finally {
          if (preview !== op) {
            preview.complete('rolled-back', [], 'edit-failed');
          }
        }
      }
      throw error;
    }

    const preview = transactions.current('edit', edit.id);
    if (!committed && preview !== op) {
      op.skip();
    }

    return { reply: result.reply, previewOpId: preview?.opId };

    function activatePreview(transaction: EditTransaction, replaces?: EditTransaction) {
      transactions.activate(
        transaction,
        {
          owner,
          modal: modal === 'selection-outline' ? undefined : modal,
          rollback: (reason) => rollbackPreview(owner, reason)
        },
        command.requestId,
        replaces
      );
    }
  }

  /** Drops the rendered preview. Keep tile-preview state so an edit can report that its source revision went stale. */
  function rollbackPreview(owner: string, reason?: EditInterrupt) {
    if (reason === 'terminate' || reason === 'dispose') {
      floating = undefined;
      tilePreview = undefined;
      return;
    }

    // A stale preview's state already names an older revision; any other rollback must not leave state the edit
    // could later apply at the same revision.
    if (floating || reason !== 'stale-preview') {
      editStates.delete(owner);
    }

    if (floating) {
      floating = undefined;
      viewport.renderer?.setFloating(undefined);
      scheduleDraw();
    }

    dropPreview();
  }

  /**
   * The layers as the views show them: the document's, with the tiles of the edit preview in place of their own, as
   * new maps over the same immutable tiles. Overview pages derived from previewed tiles may stay in the renderer's
   * page cache, which is content-addressed and pruned like any other derived page.
   */
  function shownLayers(): Layer[] {
    if (!tilePreview || previewHidden) {
      return document.layers;
    }
    if (
      shown?.layers === document.layers &&
      shown.revision === document.revision &&
      shown.preview === tilePreview
    ) {
      return shown.result;
    }

    const byLayer = new Map<string, PreviewTile[]>();
    for (const tile of tilePreview.tiles.values()) {
      const tiles = byLayer.get(tile.layerId);
      if (tiles) {
        tiles.push(tile);
      }
      else {
        byLayer.set(tile.layerId, [tile]);
      }
    }

    const result = document.layers.map((layer) => {
      const tiles = byLayer.get(layer.id);
      if (!tiles) {
        return layer;
      }
      const replaced = new Map(layer.tiles);
      for (const tile of tiles) {
        if (tile.pixels) {
          replaced.set(tile.key, tile.pixels);
        }
        else {
          replaced.delete(tile.key);
        }
      }

      return { ...layer, tiles: replaced };
    });
    shown = { layers: document.layers, revision: document.revision, preview: tilePreview, result };
    return result;
  }

  /** Stops showing the edit preview and reloads the document's own tiles in its place. */
  function dropPreview() {
    if (!tilePreview) {
      return;
    }
    const tiles = [...tilePreview.tiles.values()].map(previewChange);
    tilePreview = undefined;
    viewport.renderer?.restore(tiles, document.layers);
    scheduleDraw();
  }

  /** Runs an export with the document's own tiles in place of the edit preview, which shows again afterwards. */
  async function withoutPreview(action: () => Promise<void>) {
    const tiles = tilePreview && [...tilePreview.tiles.values()].map(previewChange);
    if (!tiles?.length) {
      return action();
    }
    previewHidden = true;
    viewport.renderer?.restore(tiles, document.layers);
    try {
      await action();
    } finally {
      previewHidden = false;
      viewport.renderer?.restore(tiles, document.layers);
      scheduleDraw();
    }
  }

  /**
   * Bakes a raster layer into the raster layer right below it in the same folder with its blend mode and opacity,
   * clipped to the lower layer when that is its clipping base. Both must show, folders included; they are next to
   * each other on the canvas, so the result composites as they did. Returns the lower layer's changed tiles for
   * `renderer.restore`, which reloads them by key.
   */
  async function mergeDown(upperId: string) {
    const below = siblingBelow(document.nodes, upperId);
    const upper = document.layers.find((layer) => layer.id === upperId),
      lower = document.layers.find((layer) => layer.id === below?.id);
    if (!upper || !lower) {
      throw new Error('There is no layer below to merge into.');
    }
    if (!upper.visible || !lower.visible) {
      throw new Error('Show both layers before merging them.');
    }
    // Layers clipped to the same base merge unclipped; the merged layer stays clipped to that base.
    const merged = await mergeDownTiles(upper, lower, {
      clipped: !!upper.clipping && !lower.clipping,
      linear: document.linearBlending(),
      read: loadTile,
      stage: stageLayerTile
    });
    const masks = [upper.mask, lower.mask].flatMap((mask) => (mask ? [mask] : []));
    document.mergeDown(upperId, merged);
    return [
      ...[...merged.keys()].map((key) => ({ layerId: lower.id, key, before: undefined, after: undefined })),
      ...masks.flatMap((mask) =>
        [...mask.tiles.keys()].map((key) => ({ layerId: mask.id, key, before: undefined, after: undefined }))
      )
    ];
  }

  /**
   * Multiplies the mask of raster layer `id` into its pixels and removes the mask, as one undo step. Returns the
   * changed tiles, of the pixels and of the mask, for `renderer.restore`.
   */
  async function applyMask(id: string) {
    const layer = document.node(id);
    if (!layer || layer.kind === 'group' || !layer.mask) {
      throw new Error('Only a raster layer with a mask can apply it.');
    }

    const mask = layer.mask;
    const masked = await appliedMaskTiles({ tiles: layer.tiles, mask }, loadTile, stageLayerTile);
    document.applyMask(id, masked);
    return [
      ...[...masked.keys()].map((key) => ({ layerId: id, key, before: undefined, after: undefined })),
      ...[...mask.tiles.keys()].map((key) => ({ layerId: mask.id, key, before: undefined, after: undefined }))
    ];
  }

  function stageLayerTile(pixels: Uint8Array) {
    return storage.stage(pixels, stagedLayerTiles);
  }
}

/** Identifies a preview tile by its layer and key; tile keys never contain '/'. */
function previewId(tile: Pick<PreviewTile, 'layerId' | 'key'>) {
  return `${tile.layerId}/${tile.key}`;
}

/** A preview tile as the tile change that `renderer.restore` reloads by layer and key. */
function previewChange(tile: PreviewTile): TileChange {
  return { layerId: tile.layerId, key: tile.key, before: undefined, after: undefined };
}
