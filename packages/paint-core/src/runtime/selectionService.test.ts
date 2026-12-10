import { createRoot, onCleanup } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import { createMemoryStorage } from '../composition/memoryStorage';
import { createDocument } from '../document';
import type { PaintEvent } from '../protocol';
import * as selectionPixels from '../selection';
import { areaSelection, emptySelection, summarizeSelection, type SelectionPreview } from '../selectionMask';
import { TILE_BYTES } from '../tilePixels';
import { createSelectionService } from './selectionService';
import { systemClock } from './context';
import { createEditTransactions } from './transactions';

afterEach(() => {
  vi.useRealTimers();
});

it('keeps the gesture preview separate from the mask and cancels marching ants on disposal', async () => {
  vi.useFakeTimers();
  const { selection, renderer, scheduleDraw, post, dispose } = await start();
  try {
    const mask = areaSelection({ left: 2, top: 3, width: 1, height: 1 }, Uint8Array.of(255));
    selection.changeSelection(mask);
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: 'selection', selection: summarizeSelection(mask), hasClipboard: false
    });

    const preview: SelectionPreview = { kind: 'offset', offset: { x: 6, y: 7 } };
    selection.setView({ type: 'selection-view', animate: false, preview });
    const replacement = createRendererDouble();
    selection.attach(replacement);
    expect(replacement.setSelection).toHaveBeenCalledExactlyOnceWith(mask, false);
    expect(replacement.previewSelection).toHaveBeenCalledExactlyOnceWith(preview);
    expect(selection.mask).toBe(mask);

    selection.setView({ type: 'selection-view', animate: true });
    scheduleDraw.mockClear();
    selection.framePresented(renderer, false);
    await vi.advanceTimersByTimeAsync(33);
    expect(scheduleDraw).toHaveBeenCalledTimes(1);

    selection.framePresented(renderer, false);
    await dispose();
    await vi.advanceTimersByTimeAsync(33);
    expect(scheduleDraw).toHaveBeenCalledTimes(1);
  } finally {
    await dispose();
  }
});

it('retains copied tile versions when clearing the mask and reports the clipboard without dirtying the drawing', async () => {
  const { selection, document, post, changed, dispose } = await start();
  try {
    const tile = new Uint8Array(TILE_BYTES);
    tile.set([10, 20, 30, 255]);
    document.commit([{ layerId: document.activeId, key: '0,0', before: undefined, after: tile }]);

    selection.changeSelection(areaSelection({ left: 0, top: 0, width: 1, height: 1 }, Uint8Array.of(255)));
    await selection.edit({ type: 'selection', action: 'copy', layerId: document.activeId, layerRevision: document.layerRevision });
    expect(changed).not.toHaveBeenCalled();
    expect([...selection.clipboardTiles()]).toHaveLength(1);

    selection.changeSelection(emptySelection);
    expect([...selection.clipboardTiles()]).toHaveLength(1);
    expect(post).toHaveBeenLastCalledWith({
      type: 'selection', selection: summarizeSelection(emptySelection), hasClipboard: true
    });
  } finally {
    await dispose();
  }
});

it('accepts the selection after a feature edit and rejects it after a layer edit', async () => {
  const { selection, document, receipt, dispose } = await start();
  try {
    const tile = new Uint8Array(TILE_BYTES).fill(255);
    document.commit([{ layerId: document.activeId, key: '0,0', before: undefined, after: tile }]);
    selection.changeSelection(areaSelection({ left: 0, top: 0, width: 1, height: 1 }, Uint8Array.of(255)));
    const { activeId: layerId, layerRevision } = document.state();
    const copy = { type: 'selection', action: 'copy', layerId, layerRevision } as const;

    document.setFeature('symmetry', { mode: 'vertical' });
    expect(document.state()).toMatchObject({ layerRevision, revision: layerRevision + 1 });
    await selection.edit(copy);
    expect([...selection.clipboardTiles()]).toHaveLength(1);

    document.commit([{ layerId, key: '0,0', before: tile, after: undefined }]);
    await expect(selection.edit(copy)).rejects.toThrow('The layer changed. Select the pixels again.');
    expect(receipt).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'selection', status: 'rejected' }));
  } finally {
    await dispose();
  }
});

it('moves the selection mask without a receipt or checkpoint when there are no pixels to move', async () => {
  const { selection, document, post, receipt, changed, dispose } = await start();
  const edit = vi.spyOn(selectionPixels, 'editSelection').mockResolvedValueOnce([]);
  try {
    document.commit([{ layerId: document.activeId, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }]);
    const layerRevision = document.layerRevision;
    selection.changeSelection(areaSelection({ left: 0, top: 0, width: 1, height: 1 }, Uint8Array.of(255)));
    await selection.edit({ type: 'selection', action: 'move', layerId: document.activeId, layerRevision, offset: { x: 2, y: 3 } });
    expect(post.mock.lastCall?.[0]).toMatchObject({
      type: 'selection', hasClipboard: false,
      selection: { selected: true, inverted: false, bounds: { left: 2, top: 3, right: 3, bottom: 4 } }
    });
    expect(document.layerRevision).toBe(layerRevision);
    expect(receipt).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  } finally {
    edit.mockRestore();
    await dispose();
  }
});

/** Runs the selection service with an owned timer and an independent raster document. */
async function start() {
  const document = createDocument();
  const store = await createMemoryStorage()('selection-test');
  const renderer = createRendererDouble({ showsSelection: () => true });
  const scheduleDraw = vi.fn();
  const changed = vi.fn();
  const post = vi.fn<(event: PaintEvent) => void>();
  const receipt = vi.fn();
  const transactions = createEditTransactions({ revision: () => document.revision, post: receipt });
  const { selection, dispose } = createRoot((dispose) => ({
    dispose,
    selection: createSelectionService({ document, post, onCleanup, transactions, clock: systemClock }, {
      viewport: { renderer, lost: false, scheduleDraw },
      storage: {
        requireStore: () => store,
        stage: async (pixels) => store.capture(pixels),
        changed,
        pauseCollect: vi.fn(),
        scheduleCollect: vi.fn()
      }
    })
  }));
  return {
    selection, document, post, receipt, renderer, scheduleDraw, changed,
    async dispose() {
      dispose();
      await store.close();
    }
  };
}
