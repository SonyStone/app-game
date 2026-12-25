import { prepareLayerOverview } from '../virtualPages';
import type { MutationPolicy } from './mutationPolicy';
import { adjustmentNames, adjustmentTable, type AdjustmentSettings } from '../adjustments';
import { attempt } from '../asyncResult';
import type { PaintRenderer } from '../composition/contracts';
import type { PreviewTile } from '../composition/documentEdit';
import type { Layer, TileChange } from '../document';
import { canonicalJson } from '../documentFeatures';
import { coverageReader } from '../layerMask';
import { appliedMaskTiles, mergeDownTiles, mergeStyledTiles } from '../layerMerge';
import { orderEffects, type LayerEffect } from '../layerEffects';
import { blendsWithClipped, shownLayers as shownNodes, siblingBelow } from '../layerTree';
import type { OperationSettlement } from '../operations/documentOperations';
import { commandModalOperation, modalEditPolicy, type EditInterrupt } from '../operations/modalPolicy';
import { unpackTile, type TileData } from '../tilePixels';
import type { Command } from './context';
import { dirtyDocumentLayers } from './receiptDocument';
import type { EditTransaction } from './transactions';
import { currentEffectPreview, finishOwnEffects, type CoverageRuntime } from './effectService';
import { loadTile, stage } from './storageService';
import { publishCommit } from './drawingState';
import { changeSelection } from './selectionService';
import { requireStore, type RuntimeState } from './runtimeState';

/** Reattaches floating pixels after renderer recovery. */
export function attach(runtime: Pick<RuntimeState, 'edit'>, renderer: PaintRenderer) {
  const edits = runtime.edit;
  renderer.setFloating(edits.floating);
}

/** Discards interaction state from the previous drawing after a successful replacement. */
export function reset(runtime: Pick<RuntimeState, 'edit' | 'frame'>) {
  const edits = runtime.edit;
  edits.editStates.clear();
  edits.lastEdit = undefined;
  edits.floating = undefined;
  runtime.frame.renderer?.setFloating(undefined);
  edits.tilePreview = undefined;
}

/** A preview is readable only at the revision it was made for. */
export function dropStalePreview(runtime: Pick<RuntimeState, 'document' | 'edit' | 'transactions'>) {
  const { document, transactions } = runtime;
  const edits = runtime.edit;
  if (edits.tilePreview && edits.tilePreview.revision !== document.layerRevision) {
    return transactions.interrupt('stale-preview');
  }
}

type EditRuntime = Pick<
  RuntimeState,
  | 'allocateId' | 'document' | 'drawInline' | 'edit' | 'emit' | 'frame' | 'modules' | 'post'
  | 'save' | 'selection' | 'transactions' | 'view'
>;

/** Runs a registered edit, posting its requested reply after preview acceptance or commit publication. */
export async function edit(runtime: EditRuntime, command: Command<'edit'>) {
  const { post, transactions } = runtime;
  const result = await attempt(() =>
    transactions.run('edit', (op) => runEdit(runtime, command, op), command.requestId, 'rollback'));
  if (command.requestId !== undefined) {
    const previewOpId = result.ok ? result.value.previewOpId : undefined;
    post({
      type: 'edited',
      requestId: command.requestId,
      result: result.ok ? { ok: true, value: result.value.reply } : { ok: false, error: result.error.message },
      ...(result.ok ? { settlement: result.value.settlement } : {}),
      ...(previewOpId === undefined ? {} : { previewOpId })
    });
  } else if (!result.ok) {
    throw result.error;
  }
}

type HistoryRuntime = Pick<RuntimeState, 'document' | 'emit' | 'frame' | 'transactions'>;

/** Applies the interactive undo or redo policy before restoring history. */
export async function undoRedo(runtime: HistoryRuntime, command: Command<'undo' | 'redo'>) {
  const { transactions } = runtime;
  const modal = modalEditPolicy(commandModalOperation(command.type), new Set([transactions.modal]));
  if (modal.action === 'cancel') {
    await transactions.interrupt(command.type);
    return;
  }

  if (modal.action === 'refuse') {
    throw new Error(modal.reason);
  }

  await changeHistory(runtime, command.type);
}

/** Restores a history step after the caller has decided how to handle the active preview. */
export function changeHistory(runtime: HistoryRuntime, type: 'undo' | 'redo', requestId?: string, policy?: MutationPolicy) {
  const { transactions } = runtime;
  return transactions.run('history', (op) => restoreHistory(runtime, type, op, policy), requestId);
}

async function restoreHistory(runtime: HistoryRuntime, type: 'undo' | 'redo', op: EditTransaction, policy?: MutationPolicy): Promise<OperationSettlement> {
  const { document, transactions } = runtime;
  const unchanged = { status: 'noop', reason: type === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.' } as const;
  // With an empty stack, the history handler cancels a stroke and leaves an edit preview open.
  const { canUndo, canRedo } = document.state();
  if (!(type === 'undo' ? canUndo : canRedo)) {
    if (transactions.current('stroke')) {
      await transactions.interrupt(type);
      skipUnchanged(runtime, op);
      return { status: 'rolled-back', reason: 'Stroke canceled.', canceledModal: true };
    }

    skipUnchanged(runtime, op);
    return unchanged;
  }

  await transactions.interrupt(type, undefined, undefined, policy?.editModal);
  const before = document.nodes;
  const restored = type === 'undo' ? document.undo() : document.redo();
  if (!restored) {
    skipUnchanged(runtime, op);
    return unchanged;
  }

  op.complete('committed', dirtyDocumentLayers(before, document.nodes, restored));
  publishCommit(runtime);
  runtime.frame.renderer?.restore(restored, document.layers);
  await runtime.frame.renderer?.prepareOverview(document.layers);
  return { status: 'committed' };
}

/** Pins a new local-undo source without interrupting a preview when the source is unchanged. */
export function setHistorySource(runtime: Pick<RuntimeState, 'document' | 'emit' | 'transactions'>, command: Command<'history-source'>, requestId?: string, policy?: MutationPolicy) {
  const { document, transactions } = runtime;
  return transactions.run('history', async (op) => {
    // An unchanged source leaves an open preview alone.
    if (command.id === document.historySourceSnapshot().id) {
      skipUnchanged(runtime, op);
      return;
    }

    await transactions.interrupt('history-source', undefined, undefined, policy?.editModal);
    const before = document.revision;
    document.selectHistorySource(command.id);
    if (document.revision === before) {
      skipUnchanged(runtime, op);
      return;
    }

    op.complete('committed');
    runtime.emit({ statusChanged: true });
  }, requestId);
}

/** Updates the blending mode and applies it before publishing the new document state. */
export function setBlending(runtime: Pick<RuntimeState, 'document' | 'emit' | 'transactions'>, command: Command<'blending'>, requestId?: string, policy?: MutationPolicy) {
  const { document, transactions } = runtime;
  return transactions.run('edit', async (op) => {
    if (command.linear === document.linearBlending()) {
      skipUnchanged(runtime, op);
      return;
    }

    await transactions.interrupt('blending', undefined, undefined, policy?.editModal);
    const before = document.revision;
    document.setLinearBlending(command.linear);
    if (document.revision === before) {
      skipUnchanged(runtime, op);
      return;
    }

    op.complete('committed');
    runtime.emit({ blendingChanged: true });
    publishCommit(runtime);
  }, requestId);
}

type LayerRuntime = CoverageRuntime & HistoryRuntime & Pick<RuntimeState, 'edit' | 'save'>;

/** Applies the layer action and settles any preview it invalidates before publishing the layer commit. */
export function changeLayer(runtime: LayerRuntime, command: Command<'layer'>, requestId?: string, policy?: MutationPolicy) {
  const { transactions } = runtime;
  return transactions.run('layer', (op) => applyLayerAction(runtime, command, op, policy), requestId);
}

async function applyLayerAction(
  runtime: LayerRuntime,
  command: Command<'layer'>, op: EditTransaction, policy?: MutationPolicy
): Promise<OperationSettlement> {
  const { document, transactions } = runtime;
  const edits = runtime.edit;
  const { action } = command;
  if (policy?.checkLayerAction !== false) {
    const unchanged = checkLayerAction(runtime, action);
    if (unchanged) {
      skipUnchanged(runtime, op);
      return unchanged;
    }
  }

  await transactions.interrupt('layer', undefined, undefined, policy?.editModal);
  const revision = document.revision;
  const previousNodes = document.nodes;
  const before = document.layers.map((layer) => layer.id);
  let merged: TileChange[] | undefined;
  try {
    if (action.type === 'merge-down') {
      merged = await mergeDown(runtime, action.id);
    } else if (action.type === 'apply-mask') {
      merged = await applyMask(runtime, action.id);
    } else if (action.type === 'add-adjustment') {
      const { settings, place, clipping } = action;
      const table = await adjustmentTable(settings);
      document.addAdjustment({ name: adjustmentNames[settings.kind], settings, table }, place, clipping);
    } else if (action.type === 'adjust') {
      document.setAdjustment(action.id, action.settings, await adjustmentTable(action.settings));
    }
  } finally {
    edits.stagedLayerTiles.clear();
  }
  if (!runtimeActions.has(action.type)) {
    document.changeLayer(action);
  }
  if (document.revision === revision) {
    skipUnchanged(runtime, op);
    return { status: 'noop', reason: 'The layer edit changed nothing.' };
  }

  // The preview's rollback receipt precedes the layer change's, at the revision that invalidated it.
  try {
    await transactions.interrupt('layer-changed');
  } finally {
    op.complete('committed', dirtyDocumentLayers(previousNodes, document.nodes, merged));
    publishCommit(runtime);
  }

  // A new mask is painted at once, with its red overlay.
  if (action.type === 'add-mask') {
    runtime.emit({ maskOverlay: true });
  }
  // Selection changes no pixels or composition, but may change the mask the overlay shows. Other actions
  // recomposite; only a deleted layer's resident tiles are released, and every other layer's GPU cache
  // survives.
  if (action.type !== 'select' && runtime.frame.renderer) {
    const kept = new Set(document.layers.map((layer) => layer.id));
    for (const id of before) {
      if (!kept.has(id)) {
        runtime.frame.renderer.releaseLayer(id);
      }
    }
    if (merged) {
      runtime.frame.renderer.restore(merged, document.layers);
    }
    runtime.frame.renderer.recomposite();
    await runtime.frame.renderer.prepareOverview(document.layers);
  }

  return { status: 'committed' };
}

/** Actions that need more than the document has: pixels from storage, or the codec's colors. */
const runtimeActions = new Set<Command<'layer'>['action']['type']>(['merge-down', 'apply-mask', 'add-adjustment', 'adjust']);

function checkLayerAction(runtime: Pick<RuntimeState, 'document'>, action: Command<'layer'>['action']): OperationSettlement | undefined {
  const { document } = runtime;
  const targets = 'id' in action ? [action.id] : 'ids' in action ? action.ids : [];
  const place = action.type === 'relocate' ? action : 'place' in action ? action.place : undefined;
  const missing = [...targets, place?.parentId, place?.anchorId].find((id) =>
    id != null && !document.nodes.some((node) => node.id === id)
  );
  if (missing !== undefined) {
    return { status: 'refused', code: 'missing-target', reason: `Layer ${missing} does not exist.` };
  }

  if (action.type === 'adjust') {
    const node = document.node(action.id);
    const current = node?.kind === 'group' ? undefined : node?.adjustmentSettings;
    if (canonicalJson(current ?? null) === canonicalJson(action.settings)) {
      return { status: 'noop', reason: 'The adjustment already has those settings.' };
    }
  }

  if (action.type === 'update' || action.type === 'update-mask') {
    const node = document.nodes.find(({ id }) => id === action.id);
    const target = action.type === 'update' ? node : node?.mask;
    if (target && Object.entries(action.patch).every(([key, value]) => {
      const current = Reflect.get(target, key);
      // Older rasters omit these flags when disabled, which is equivalent to an explicit false, and a full Fill.
      if (key === 'fill') {
        return (current ?? 1) === (value ?? 1);
      }

      if (key === 'effects') {
        return canonicalJson(current ?? []) === canonicalJson(orderEffects(value as LayerEffect[]));
      }

      return key === 'alphaLock' || key === 'clipping' ? (current ?? false) === (value ?? false) : current === value;
    })) {
      return { status: 'noop', reason: 'The layer already has those values.' };
    }
  }
}

/**
 * A command that changed nothing emits no receipt, but still answers with a `state` event as every document command
 * did before receipts existed: callers and verifications wait for it.
 */
function skipUnchanged(runtime: Pick<RuntimeState, 'emit'>, op: EditTransaction) {
  op.skip();
  runtime.emit({ statusChanged: true });
}

/** Runs a module edit and returns its reply and surviving preview ID. */
async function runEdit(runtime: EditRuntime, command: Command<'edit'>, op: EditTransaction) {
  const { allocateId, document, modules, transactions } = runtime;
  const edits = runtime.edit;
  const unchanged = { status: 'noop', reason: 'The edit changed nothing.' } as const;
  const edit = modules.edits.find((candidate) => candidate.id === command.edit);
  if (!edit) {
    throw new Error(`Document edit "${command.edit}" is not installed.`);
  }

  const interaction = transactions.current('edit', edit.id);
  if (command.previewOpId !== undefined && command.previewOpId !== interaction?.opId) {
    op.skip();
    return { reply: undefined, previewOpId: undefined, settlement: unchanged };
  }

  const { id: owner, modal } = edit;
  const boundary = modal === 'selection-outline' ? modal : 'edit';
  const keepsTransform = boundary === 'selection-outline' && transactions.modal === 'transform';
  await transactions.interrupt(boundary, edit.id);
  if (runtime.frame.lost || !runtime.frame.renderer) {
    throw new Error('Restore the renderer before editing the drawing.');
  }
  const before = document.nodes;
  const revision = document.revision;
  const previousSelection = runtime.selection.selection;
  /** The edit asked to stop showing its floating pixels once its changes are committed. */
  let clearFloating = false;
  /** The edit showed a preview, or asked to stop showing it once its changes are committed. */
  let showedPreview = false,
    clearPreview = false;
  const hideFloating = (hold: boolean) => {
    if (!clearFloating || !edits.floating) {
      return;
    }
    edits.floating = undefined;
    runtime.frame.renderer?.setFloating(undefined);
    if (hold) {
      runtime.frame.renderer?.holdPresented();
    }
    runtime.emit({ frameDirty: true });
  };
  let reverted: readonly TileChange[] = [];
  let editState = edits.editStates.get(edit.id);
  let result: Awaited<ReturnType<typeof edit.run>>;
  try {
    result = await edit.run(
      {
        allocateId,
        layers: document.layers,
        active: document.activeLayer,
        mask: document.activeMask,
        maskGoal: runtime.view.maskPaint === 'reveal' ? 255 : 0,
        readTile: async (pixels) =>
          unpackTile(pixels instanceof Uint8Array ? pixels : await requireStore(runtime).read(pixels)),
        readCoverage: coverageReader((tile) => loadTile(runtime, tile)),
        linearBlending: document.linearBlending(),
        selection: previousSelection,
        state: { get: () => editState, set: (value) => { editState = value; } },
        floating: {
          resampleTiles: runtime.frame.renderer.resampleTiles,
          prepareOverview: prepareLayerOverview,
          show(pixels) {
            edits.floating = { ...pixels };
            runtime.frame.renderer?.setFloating(edits.floating);
            runtime.emit({ frameDirty: true });
          },
          move(matrix, interpolation, warp) {
            if (!edits.floating) {
              return;
            }
            const renderer = runtime.frame.renderer;
            const placement = { ...edits.floating, matrix, interpolation, warp };
            edits.floating = placement;
            renderer?.moveFloating(matrix, interpolation, warp);
            runtime.emit({ frameDirty: true });
            return () => edits.floating === placement && runtime.frame.renderer === renderer && !runtime.frame.lost;
          },
          async clear() {
            // The frame kept on screen until the result has loaded shows the latest move.
            if (edits.floating && runtime.frame.redraw) {
              await runtime.drawInline('preview-acceptance');
            }
            clearFloating = true;
          }
        },
        history: document.undoSteps(),
        revision: document.layerRevision,
        preview: {
          show(tiles) {
            const previous = edits.tilePreview?.tiles ?? new Map<string, PreviewTile>();
            const next = new Map(tiles.map((tile) => [previewId(tile), { ...tile }]));
            edits.tilePreview = { tiles: next, revision: document.layerRevision };
            showedPreview = true;
            clearPreview = false;
            // Only tiles whose shown pixels changed reload.
            const changed = [
              ...[...next].filter(([id, tile]) => previous.get(id)?.pixels !== tile.pixels || !previous.has(id)),
              ...[...previous].filter(([id]) => !next.has(id))
            ].map(([, tile]) => previewChange(tile));
            runtime.frame.renderer?.restore(changed, document.layers);
            runtime.emit({ frameDirty: true });
          },
          clear() {
            clearPreview = true;
          }
        }
      },
      command.command
    );

    if (result.amend) {
      if (edits.lastEdit?.edit !== edit.id) {
        throw new Error('The drawing changed while this edit was in progress.');
      }

      reverted = document.amendLatest(edits.lastEdit.historyId, result.changes, result.layer);
    } else if (result.changes.length || result.layer) {
      document.commit(result.changes, result.layer);
    }
    edits.editStates.set(edit.id, editState);
  } catch (error) {
    // A failed result leaves the document unchanged; floating pixels must not stay on screen for it.
    hideFloating(false);
    if (clearPreview) {
      dropPreview(runtime);
    }
    if (!interaction && !keepsTransform && (edits.tilePreview || edits.floating)) {
      rollbackPreview(runtime, edit.id);
    }
    if (interaction && !edits.tilePreview && !edits.floating) {
      interaction.complete('rolled-back', [], 'edit-failed');
    }
    throw error;
  }

  /** The tiles of a preview the edit stopped showing, which reload with the committed changes. */
  const previewed = clearPreview && edits.tilePreview ? [...edits.tilePreview.tiles.values()].map(previewChange) : [];
  if (clearPreview) {
    edits.tilePreview = undefined;
  }

  if (result.changes.length) {
    edits.lastEdit = { edit: edit.id, historyId: document.latestHistoryId! };
  } else if (result.amend) {
    edits.lastEdit = undefined;
  }

  const restored = [...reverted, ...result.changes];
  const committed = document.revision !== revision;
  const previewRemaining = !keepsTransform && ((edits.floating && !clearFloating) || edits.tilePreview);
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
  if (showedPreview && edits.tilePreview) {
    edits.tilePreview.revision = document.layerRevision;
  }

  if (previewRemaining && !interaction) {
    activatePreview(committed ? transactions.start('edit', command.requestId, 'rollback') : op);
  } else if (!previewRemaining && interaction && !committed) {
    interaction.complete('rolled-back', [], 'preview-cleared', command.requestId);
  }

  try {
    // Publication replaces arrays with storage references. Validate the exact committed layer first.
    const prepared = result.overview;
    const layer = prepared && document.layers.find((layer) => layer.id === prepared.layerId);
    const overview = prepared && layer && layer.tiles.size === prepared.tiles.size &&
      [...prepared.tiles].every(([key, pixels]) => layer.tiles.get(key) === pixels) ? prepared : undefined;

    if (committed) {
      publishCommit(runtime);
    }

    if (committed || previewed.length) {
      runtime.frame.renderer.restore([...restored, ...previewed], document.layers);
    }

    if (committed) {
      await runtime.frame.renderer.prepareOverview(document.layers, overview);
    } else if (previewed.length) {
      runtime.emit({ frameDirty: true });
    }

    // After `restore`, which drops held frames: the presented frame stays until the result has loaded.
    hideFloating(restored.length > 0);
    // Floating pixels that stay over their own commit, as a stamped copy's do, wait for its pixels the same way.
    const stamped = committed && interaction !== undefined && edits.floating !== undefined;
    if ((previewed.length && restored.length) || stamped) {
      runtime.frame.renderer.holdPresented();
    }

    if (result.selection) {
      changeSelection(runtime, result.selection);
    }
  } catch (error) {
    hideFloating(false);
    const preview = transactions.current('edit', edit.id);
    if (preview) {
      try {
        rollbackPreview(runtime, edit.id);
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

  const selectionChanged = result.selection !== undefined && result.selection !== previousSelection;
  const settlement: OperationSettlement = committed || selectionChanged || preview
    ? { status: 'committed' }
    : result.noopReason
      ? { status: 'noop', reason: result.noopReason }
      : interaction ? { status: 'rolled-back', reason: 'The preview closed without a document change.' } : unchanged;
  return { reply: result.reply, previewOpId: preview?.opId, settlement };

  function activatePreview(transaction: EditTransaction, replaces?: EditTransaction) {
    transactions.activate(
      transaction,
      {
        owner,
        modal: modal === 'selection-outline' ? undefined : modal,
        rollback: (reason) => rollbackPreview(runtime, owner, reason)
      },
      command.requestId,
      replaces
    );
  }
}

type PreviewRuntime = Pick<RuntimeState, 'document' | 'edit' | 'emit' | 'frame'>;

/** Drops the rendered preview. Keep tile-preview state so an edit can report that its source revision went stale. */
function rollbackPreview(runtime: PreviewRuntime, owner: string, reason?: EditInterrupt) {
  const edits = runtime.edit;
  if (reason === 'terminate' || reason === 'dispose') {
    edits.floating = undefined;
    edits.tilePreview = undefined;
    return;
  }

  // A stale preview's state already names an older revision; any other rollback must not leave state the edit
  // could later apply at the same revision.
  if (edits.floating || reason !== 'stale-preview') {
    edits.editStates.delete(owner);
  }

  if (edits.floating) {
    edits.floating = undefined;
    runtime.frame.renderer?.setFloating(undefined);
    runtime.emit({ frameDirty: true });
  }

  dropPreview(runtime);
}

/** Shows adjustment `id` with other settings until the document changes; the latest command wins. */
export function previewAdjustment(
  runtime: Pick<RuntimeState, 'document' | 'edit' | 'emit'>,
  { id, settings }: { id: string; settings?: AdjustmentSettings }
) {
  const { document, edit, emit } = runtime;
  const shown = edit.adjustmentPreview;
  if (!settings) {
    edit.adjustmentPreview = undefined;
    emit({ frameDirty: true });
    return;
  }

  // The colors shown so far stay until the new ones are made, so that a drag does not flicker.
  const preview: NonNullable<typeof shown> = { id, revision: document.layerRevision, table: shown?.id === id ? shown.table : undefined };
  edit.adjustmentPreview = preview;
  void adjustmentTable(settings).then(
    (table) => {
      if (edit.adjustmentPreview === preview) {
        preview.table = table;
        emit({ frameDirty: true });
      }
    },
    // The committing action reports settings that cannot be shown.
    () => undefined
  );
}

/** Shows node `id` with other effects until the document changes; the latest command wins. */
export function previewEffects(
  runtime: Pick<RuntimeState, 'document' | 'edit' | 'emit'>,
  { id, effects }: { id: string; effects?: LayerEffect[] }
) {
  const { document, edit, emit } = runtime;
  const nodes = document.nodes.map((node) => (node.id === id && effects ? { ...node, effects } : node));
  edit.effectPreview = effects && { nodes, revision: document.layerRevision };
  emit({ frameDirty: true });
}

/**
 * The layers as the views show them: the document's, with the colors of an adjustment or the effects being dragged, or
 * with the tiles of the edit preview in place of their own, as new maps over the same immutable tiles. Overview pages
 * derived from previewed tiles may stay in the renderer's page cache, which is content-addressed and pruned like any
 * other derived page.
 */
export function shownLayers(runtime: Pick<RuntimeState, 'document' | 'edit'>): Layer[] {
  const { document } = runtime;
  const edits = runtime.edit;
  const adjusted = edits.previewHidden ? undefined : edits.adjustmentPreview;
  if (adjusted?.table && adjusted.revision === document.layerRevision) {
    const { id, table } = adjusted;
    return document.layers.map((layer) => (layer.id === id && layer.adjustment ? { ...layer, adjustment: table } : layer));
  }

  const styled = edits.previewHidden ? undefined : currentEffectPreview(runtime);
  if (styled) {
    const coverage = document.effectCoverage;
    if (styled.shown?.coverage !== coverage) {
      styled.shown = { coverage, layers: shownNodes(styled.nodes, coverage) as Layer[] };
    }

    return styled.shown.layers;
  }

  if (!edits.tilePreview || edits.previewHidden) {
    return document.layers;
  }
  if (
    edits.shown?.layers === document.layers &&
    edits.shown.revision === document.layerRevision &&
    edits.shown.preview === edits.tilePreview
  ) {
    return edits.shown.result;
  }

  const byLayer = new Map<string, PreviewTile[]>();
  for (const tile of edits.tilePreview.tiles.values()) {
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
  edits.shown = { layers: document.layers, revision: document.layerRevision, preview: edits.tilePreview, result };
  return result;
}

/** Stops showing the edit preview and reloads the document's own tiles in its place. */
function dropPreview(runtime: PreviewRuntime) {
  const { document } = runtime;
  const edits = runtime.edit;
  if (!edits.tilePreview) {
    return;
  }
  const tiles = [...edits.tilePreview.tiles.values()].map(previewChange);
  edits.tilePreview = undefined;
  runtime.frame.renderer?.restore(tiles, document.layers);
  runtime.emit({ frameDirty: true });
}

/** Runs an export with the document's own tiles in place of the edit preview, which shows again afterwards. */
export async function withoutPreview(runtime: PreviewRuntime, action: () => Promise<void>) {
  const { document } = runtime;
  const edits = runtime.edit;
  const tiles = edits.tilePreview && [...edits.tilePreview.tiles.values()].map(previewChange);
  if (!tiles?.length) {
    return action();
  }
  edits.previewHidden = true;
  runtime.frame.renderer?.restore(tiles, document.layers);
  try {
    await action();
  } finally {
    edits.previewHidden = false;
    runtime.frame.renderer?.restore(tiles, document.layers);
    runtime.emit({ frameDirty: true });
  }
}

/**
 * Bakes a raster layer into the raster layer right below it in the same folder with its blend mode and opacity,
 * clipped to the lower layer when that is its clipping base. Both must show, folders included; they are next to
 * each other on the canvas, so the result composites as they did; layer effects become pixels. Returns the lower layer's changed tiles for
 * `renderer.restore`, which reloads them by key.
 */
async function mergeDown(
  runtime: CoverageRuntime & Pick<RuntimeState, 'document' | 'edit' | 'save'>,
  upperId: string
) {
  const { document } = runtime;
  const below = siblingBelow(document.nodes, upperId);
  const upper = document.node(upperId);
  if (!upper || upper.kind === 'group' || !below || below.kind === 'group' || below.adjustment) {
    throw new Error('There is no layer below to merge into.');
  }

  const showing = document.layers.filter(({ id, visible }) => visible && (id === upperId || id === below.id));
  if (showing.length < 2) {
    throw new Error('Show both layers before merging them.');
  }

  // Layers clipped to the same base merge unclipped; the merged layer stays clipped to that base.
  const clipped = !!upper.clipping && !below.clipping;
  const within = clipped && blendsWithClipped(below);
  // A base that blends as one with its clipped layer keeps its opacity and Fill, so the pixels do not take them too.
  const lower = within ? { ...below, opacity: 1, fill: 1 } : below;
  const linear = document.linearBlending();
  const read = (tile: TileData) => loadTile(runtime, tile);
  const stage = (pixels: Uint8Array) => stageLayerTile(runtime, pixels);
  let merged: Awaited<ReturnType<typeof mergeDownTiles<TileData>>>;
  if (upper.effects || below.effects) {
    await finishOwnEffects(runtime);
    merged = await mergeStyledTiles(upper, lower, { clipped, coverage: document.effectCoverage, linear, read, stage });
  } else {
    merged = await mergeDownTiles(upper, lower, { clipped, within, linear, read, stage });
  }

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
async function applyMask(runtime: Pick<RuntimeState, 'document' | 'edit' | 'save'>, id: string) {
  const { document } = runtime;
  const layer = document.node(id);
  if (!layer || layer.kind === 'group' || !layer.mask) {
    throw new Error('Only a raster layer with a mask can apply it.');
  }

  const mask = layer.mask;
  const masked = await appliedMaskTiles({ tiles: layer.tiles, mask }, (tile) => loadTile(runtime, tile), (pixels) => stageLayerTile(runtime, pixels));
  document.applyMask(id, masked);
  return [
    ...[...masked.keys()].map((key) => ({ layerId: id, key, before: undefined, after: undefined })),
    ...[...mask.tiles.keys()].map((key) => ({ layerId: mask.id, key, before: undefined, after: undefined }))
  ];
}

function stageLayerTile(runtime: Pick<RuntimeState, 'edit' | 'save'>, pixels: Uint8Array) {
  const edits = runtime.edit;
  return stage(runtime, pixels, edits.stagedLayerTiles);
}

/** Identifies a preview tile by its layer and key; tile keys never contain '/'. */
function previewId(tile: Pick<PreviewTile, 'layerId' | 'key'>) {
  return `${tile.layerId}/${tile.key}`;
}

/** A preview tile as the tile change that `renderer.restore` reloads by layer and key. */
function previewChange(tile: PreviewTile): TileChange {
  return { layerId: tile.layerId, key: tile.key, before: undefined, after: undefined };
}
