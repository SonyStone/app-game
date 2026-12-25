import type { MutationPolicy } from './mutationPolicy';
import type { PaintRenderer } from '../composition/contracts';
import type { Layer } from '../document';
import { captureSelection, editSelection, selectedPixels, type SelectionStorage } from '../selection';
import { emptySelection, summarizeSelection, translateSelection, type SelectionMask } from '../selectionMask';
import type { Command } from './context';
import { paintTarget } from './paintTarget';
import type { EditTransaction } from './transactions';
import { pauseCollect, scheduleCollect, stage } from './storageService';
import { publishCommit } from './drawingState';
import type { RuntimeInitialState } from './middleware';
import { requireStore, type RuntimeState } from './runtimeState';

/** Restores recorded selection controls before attaching the renderer. */
export function restoreControls({ selection }: Pick<RuntimeState, 'selection'>, controls: NonNullable<RuntimeInitialState['controls']>['selection']) {
  selection.selection = controls.selection;
  selection.clipboard = controls.clipboard;
  selection.selectionPreview = controls.selectionPreview;
  selection.selectionAnimate = controls.selectionAnimate;
}

/** Applies the current selection and gesture preview to a newly started renderer. */
export function attach(runtime: Pick<RuntimeState, 'selection'>, renderer: PaintRenderer | undefined) {
  const selectionState = runtime.selection;
  renderer?.setSelection(selectionState.selection, selectionState.selectionAnimate);
  renderer?.previewSelection(selectionState.selectionPreview);
}

/** Updates transient selection controls at ingress and invalidates the selection frame. */
export function setView(runtime: Pick<RuntimeState, 'clock' | 'emit' | 'frame' | 'selection'>, command: Command<'selection-view'>) {
  const selectionState = runtime.selection;
  selectionState.selectionAnimate = command.animate;
  selectionState.selectionPreview = command.preview;
  attach(runtime, runtime.frame.renderer);
  stopAnimation(runtime);
  runtime.emit({ frameDirty: true });
}

/** Schedules the next outline frame only after a successful non-exact draw. */
export function framePresented(runtime: Pick<RuntimeState, 'clock' | 'runClock' | 'selection'>, renderer: PaintRenderer | undefined, lost: boolean) {
  const { clock } = runtime;
  const selectionState = runtime.selection;
  stopAnimation(runtime);
  if (renderer?.showsSelection() && selectionState.selectionAnimate && !lost) {
    selectionState.selectionTimer = clock.setTimeout(() => runtime.runClock({ kind: 'selection-frame' }), 33);
  }
}

/** Cancels the scheduled outline frame before a new selection or renderer takes over. */
export function stopAnimation(runtime: Pick<RuntimeState, 'clock' | 'selection'>) {
  const { clock } = runtime;
  const selectionState = runtime.selection;
  clock.clearTimeout(selectionState.selectionTimer);
}

/** Replaces the selection, outlines it and tells the editor. */
export function changeSelection(runtime: Pick<RuntimeState, 'emit' | 'frame' | 'post' | 'selection'>, next: SelectionMask) {
  const { post } = runtime;
  const selectionState = runtime.selection;
  selectionState.selection = next;
  runtime.frame.renderer?.setSelection(selectionState.selection, selectionState.selectionAnimate);
  post({ type: 'selection', selection: summarizeSelection(selectionState.selection), hasClipboard: !!selectionState.clipboard,
    ...(selectionState.copiedFrom === undefined ? {} : { source: selectionState.copiedFrom }) });
  runtime.emit({ frameDirty: true });
}

type SelectionEditRuntime = Pick<
  RuntimeState,
  | 'allocateId' | 'clock' | 'document' | 'emit' | 'frame' | 'post' | 'runClock' | 'save'
  | 'selection' | 'transactions'
>;

/** Runs a clipboard or pixel selection command against its recorded document revision. */
export function edit(runtime: SelectionEditRuntime, command: Command<'selection'>, requestId?: string, policy?: MutationPolicy) {
  const { transactions } = runtime;
  return transactions.run('selection', (op) => editPixels(runtime, command, op, policy), requestId);
}

async function editPixels(runtime: SelectionEditRuntime, command: Command<'selection'>, op: EditTransaction, policy?: MutationPolicy) {
  const { allocateId, clock, document, transactions } = runtime;
  const selectionState = runtime.selection;
  let next = selectionState.selection;
  selectionState.editingSelection = true;
  pauseCollect(runtime);
  try {
    await transactions.interrupt('selection', undefined, undefined, policy?.editModal);
    const { renderer, lost } = runtime.frame;
    if (lost || !renderer) {
      throw new Error('Restore the renderer before editing a selection.');
    }
    const stale = 'layerRevision' in command
      ? document.layerRevision !== command.layerRevision
      : document.revision !== command.revision;
    if (document.activeId !== command.layerId || stale) {
      throw new Error('The layer changed. Select the pixels again.');
    }
    const active = paintTarget(document);
    if (!active.visible) {
      throw new Error('Show the active layer before editing its pixels.');
    }
    const pixels = { read: requireStore(runtime).read, write: (pixels: Uint8Array) => stage(runtime, pixels) };
    const copies = command.action === 'copy' || command.action === 'copy-layer';
    const { layer: target, selected } =
      command.action === 'paste'
        ? { layer: active, selected: selectionState.clipboard }
        : copies
          ? await copiedPixels(document, active, selectionState.selection, pixels, clock)
          : { layer: active, selected: await captureSelection(active, selectionState.selection, pixels, clock) };
    if (!selected) {
      throw new Error('Copy or cut a selection before pasting.');
    }
    if (command.action === 'copy') {
      await requireStore(runtime).flush();
      selectionState.clipboard = selected;
      op.skip();
      return;
    }
    // A layer made from the selection takes its source's own properties, not those it shows with.
    const properties = document.nodes.find((node) => node.id === target.id) as Layer;
    const added =
      command.action === 'new-layer' || command.action === 'copy-layer'
        ? { ...properties, id: allocateId(), name: `${properties.name} selection`, tiles: new Map() }
        : undefined;
    const removing = command.action !== 'paste' && command.action !== 'copy-layer';
    const destination =
      command.action === 'cut' || command.action === 'delete' ? undefined : (added ?? target);
    const changes = await editSelection({
      selection: selected,
      source: removing ? target : undefined,
      destination,
      offset: command.action === 'move' ? command.offset : undefined,
      storage: pixels,
      clock
    });
    await requireStore(runtime).flush();
    const addedInfo = added ? { ...properties, id: added.id, name: added.name } : undefined;
    if (changes.length) {
      document.commit(changes, addedInfo);
      op.complete('committed', [...new Set(changes.map(({ layerId }) => layerId))]);
    } else {
      op.skip();
    }

    if (command.action === 'cut') {
      selectionState.clipboard = selected;
    }

    if (command.action === 'copy-layer' && changes.length) {
      selectionState.copiedFrom = target.id;
    }

    next =
      command.action === 'cut' || command.action === 'delete'
        ? emptySelection
        : command.action === 'move'
          ? translateSelection(selected.mask, command.offset ?? { x: 0, y: 0 })
          : selected.mask;
    if (!changes.length) {
      return;
    }

    // Persistence must survive failures in either GPU cache update.
    publishCommit(runtime);
    renderer.restore(changes, document.layers);
    await renderer.prepareOverview(document.layers);
  } finally {
    selectionState.editingSelection = false;
    scheduleCollect(runtime);
    changeSelection(runtime, next);
  }
}

/**
 * The pixels a copy reads and their layer: the active one, or where it has none in the selection the topmost visible
 * layer that has. After an element is lifted into a new layer, the next lasso can then take another from the same
 * sheet at once.
 */
async function copiedPixels(
  document: RuntimeState['document'],
  active: Layer,
  mask: SelectionMask,
  storage: SelectionStorage,
  clock: RuntimeState['clock']
) {
  const others = document.layers.filter((layer) => layer.visible && layer.id !== active.id).reverse();
  for (const layer of [active, ...others]) {
    const selected = await selectedPixels(layer, mask, storage, clock);
    if (selected) {
      return { layer, selected };
    }
  }

  throw new Error('The selection contains no pixels.');
}
