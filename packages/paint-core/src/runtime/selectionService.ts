import type { MutationPolicy } from './mutationPolicy';
import type { PaintRenderer } from '../composition/contracts';
import type { Layer } from '../document';
import { captureSelection, editSelection, type SelectionPixels } from '../selection';
import { emptySelection, summarizeSelection, translateSelection, type SelectionMask, type SelectionPreview } from '../selectionMask';
import type { Command, RuntimeContext } from './context';
import { paintTarget } from './paintTarget';
import type { createStorageService } from './storageService';
import type { EditTransaction } from './transactions';
import type { createViewportService } from './viewportService';

type SelectionDependencies = {
  viewport: Pick<ReturnType<typeof createViewportService>, 'renderer' | 'lost' | 'scheduleDraw'>;
  storage: Pick<ReturnType<typeof createStorageService>, 'requireStore' | 'stage' | 'changed' | 'pauseCollect' | 'scheduleCollect'>;
};

/** Owns selection and clipboard state, pixel edits and the marching-ants timer. */
export function createSelectionService(
  { document, post, onCleanup, transactions, clock, allocateId = () => crypto.randomUUID() }: Pick<RuntimeContext,
    'document' | 'post' | 'onCleanup' | 'transactions' | 'clock' | 'allocateId'>,
  { viewport, storage }: SelectionDependencies
) {
  let clipboard: SelectionPixels | undefined;
  let editingSelection = false;
  let selection: SelectionMask = emptySelection;
  let selectionPreview: SelectionPreview | undefined;
  let selectionAnimate = true;
  let selectionTimer: ReturnType<typeof clock.setTimeout> | undefined;

  onCleanup(stopAnimation);

  return {
    get mask() { return selection; },
    get editing() { return editingSelection; },
    /** Clipboard versions remain live for storage collection even when the selection changes. */
    clipboardTiles() { return clipboard?.tiles.values() ?? []; },
    /** Reads the current selection, overlay and clipboard. */
    snapshotControls: () => ({ selection, clipboard, selectionPreview, selectionAnimate }),
    /** Restores the interaction controls before drawing starts. */
    restoreControls(next: { selection: SelectionMask; clipboard?: SelectionPixels;
      selectionPreview?: SelectionPreview; selectionAnimate: boolean }) {
      ({ selection, clipboard, selectionPreview, selectionAnimate } = next);
    },
    edit, changeSelection, setView, attach, framePresented
  };

  /** Applies the current selection and gesture preview to a newly started renderer. */
  function attach(renderer: PaintRenderer | undefined) {
    renderer?.setSelection(selection, selectionAnimate);
    renderer?.previewSelection(selectionPreview);
  }

  function setView(command: Command<'selection-view'>) {
    selectionAnimate = command.animate;
    selectionPreview = command.preview;
    attach(viewport.renderer);
    stopAnimation();
    viewport.scheduleDraw();
  }

  /** Schedules the next outline frame only after a successful non-exact draw. */
  function framePresented(renderer: PaintRenderer | undefined, lost: boolean) {
    stopAnimation();
    if (renderer?.showsSelection() && selectionAnimate && !lost) {
      selectionTimer = clock.setTimeout(viewport.scheduleDraw, 33);
    }
  }

  function stopAnimation() {
    clock.clearTimeout(selectionTimer);
  }

  /** Replaces the selection, outlines it and tells the editor. */
  function changeSelection(next: SelectionMask) {
    selection = next;
    viewport.renderer?.setSelection(selection, selectionAnimate);
    post({ type: 'selection', selection: summarizeSelection(selection), hasClipboard: !!clipboard });
    viewport.scheduleDraw();
  }

  function edit(command: Command<'selection'>, requestId?: string, policy?: MutationPolicy) {
    return transactions.run('selection', (op) => editPixels(command, op, policy), requestId);
  }

  async function editPixels(command: Command<'selection'>, op: EditTransaction, policy?: MutationPolicy) {
    let next = selection;
    editingSelection = true;
    storage.pauseCollect();
    try {
      await transactions.interrupt('selection', undefined, undefined, policy?.editModal);
      const { renderer, lost } = viewport;
      if (lost || !renderer) {
        throw new Error('Restore the renderer before editing a selection.');
      }
      const stale = 'layerRevision' in command
        ? document.layerRevision !== command.layerRevision
        : document.revision !== command.revision;
      if (document.activeId !== command.layerId || stale) {
        throw new Error('The layer changed. Select the pixels again.');
      }
      const target = paintTarget(document);
      if (!target.visible) {
        throw new Error('Show the active layer before editing its pixels.');
      }
      const pixels = { read: storage.requireStore().read, write: storage.stage };
      const selected =
        command.action === 'paste' ? clipboard : await captureSelection(target, selection, pixels, clock);
      if (!selected) {
        throw new Error('Copy or cut a selection before pasting.');
      }
      if (command.action === 'copy') {
        await storage.requireStore().flush();
        clipboard = selected;
        op.skip();
        return;
      }
      // A layer made from the selection takes the active layer's own properties, not those it shows with.
      const { tiles: _tiles, ...properties } = document.activeNode as Layer;
      const added =
        command.action === 'new-layer'
          ? { ...properties, id: allocateId(), name: `${properties.name} selection`, tiles: new Map() }
          : undefined;
      const removing = command.action !== 'paste';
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
      await storage.requireStore().flush();
      const addedInfo = added ? { ...properties, id: added.id, name: added.name } : undefined;
      if (changes.length) {
        document.commit(changes, addedInfo);
        op.complete('committed', [...new Set(changes.map(({ layerId }) => layerId))]);
      } else {
        op.skip();
      }

      if (command.action === 'cut') {
        clipboard = selected;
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

      renderer.restore(changes, document.layers);
      // Mark the committed edit dirty even if preparing derived GPU pages fails.
      storage.changed();
      await renderer.prepareOverview(document.layers);
    } finally {
      editingSelection = false;
      storage.scheduleCollect();
      changeSelection(next);
    }
  }
}
