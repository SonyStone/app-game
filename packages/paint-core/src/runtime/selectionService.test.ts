import { kernelRuntime } from '../../tests/fixtures/kernelRuntime';
import { afterEach, expect, it, vi } from 'vitest';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import { createMemoryStorage } from '../composition/memoryStorage';
import type { PaintEvent } from '../protocol';
import * as selectionPixels from '../selection';
import { areaSelection, emptySelection, summarizeSelection, type SelectionPreview } from '../selectionMask';
import { TILE_BYTES } from '../tilePixels';
import * as selection from './selectionService';

afterEach(() => {
  vi.useRealTimers();
});

it('keeps the gesture preview separate from the mask and cancels marching ants on disposal', async () => {
  vi.useFakeTimers();
  const { runtime, renderer, post, dispose } = await start();
  try {
    const mask = areaSelection({ left: 2, top: 3, width: 1, height: 1 }, Uint8Array.of(255));
    selection.changeSelection(runtime, mask);
    expect(post).toHaveBeenCalledExactlyOnceWith({
      type: 'selection', selection: summarizeSelection(mask), hasClipboard: false
    });

    const preview: SelectionPreview = { kind: 'offset', offset: { x: 6, y: 7 } };
    selection.setView(runtime, { type: 'selection-view', animate: false, preview });
    const replacement = createRendererDouble();
    selection.attach(runtime, replacement);
    expect(replacement.setSelection).toHaveBeenCalledExactlyOnceWith(mask, false);
    expect(replacement.previewSelection).toHaveBeenCalledExactlyOnceWith(preview);
    expect(runtime.selection.selection).toBe(mask);

    selection.setView(runtime, { type: 'selection-view', animate: true });
    await vi.advanceTimersByTimeAsync(1);
    const frames = renderer.render.mock.calls.length;
    selection.framePresented(runtime, renderer, false);
    await vi.advanceTimersByTimeAsync(35);
    expect(renderer.render).toHaveBeenCalledTimes(frames + 1);

    await dispose();
    await vi.advanceTimersByTimeAsync(35);
    expect(renderer.render).toHaveBeenCalledTimes(frames + 1);
  } finally {
    await dispose();
  }
});

it('retains copied tile versions when clearing the mask and reports the clipboard without dirtying the drawing', async () => {
  const { runtime, document, post, dispose } = await start();
  try {
    const tile = new Uint8Array(TILE_BYTES);
    tile.set([10, 20, 30, 255]);
    document.commit([{ layerId: document.activeId, key: '0,0', before: undefined, after: tile }]);

    selection.changeSelection(runtime, areaSelection({ left: 0, top: 0, width: 1, height: 1 }, Uint8Array.of(255)));
    await selection.edit(runtime, { type: 'selection', action: 'copy', layerId: document.activeId, layerRevision: document.layerRevision });
    expect(runtime.save.saveVersion).toBe(0);
    expect([...(runtime.selection.clipboard?.tiles.values() ?? [])]).toHaveLength(1);

    selection.changeSelection(runtime, emptySelection);
    expect([...(runtime.selection.clipboard?.tiles.values() ?? [])]).toHaveLength(1);
    expect(post).toHaveBeenLastCalledWith({
      type: 'selection', selection: summarizeSelection(emptySelection), hasClipboard: true
    });
  } finally {
    await dispose();
  }
});

it('copies into a new layer from the sheet below once the active layer has nothing selected', async () => {
  const { runtime, document, dispose } = await start();
  try {
    const sheetId = document.activeId;
    const sheet = new Uint8Array(TILE_BYTES).fill(255);
    document.commit([{ layerId: sheetId, key: '0,0', before: undefined, after: sheet }]);
    const lift = (left: number) => {
      selection.changeSelection(runtime, areaSelection({ left, top: 0, width: 1, height: 1 }, Uint8Array.of(255)));
      return selection.edit(runtime, {
        type: 'selection', action: 'copy-layer', layerId: document.activeId, layerRevision: document.layerRevision
      });
    };

    await lift(0);
    const kept = document.layers[0]!.tiles.get('0,0');
    const first = document.activeId;
    expect(first).not.toBe(sheetId);
    await lift(5);
    expect(document.nodes.map(({ id }) => id)).toEqual([sheetId, first, document.activeId]);
    expect(document.layers.map(({ tiles }) => tiles.size)).toEqual([1, 1, 1]);
    expect(document.layers[0]!.tiles.get('0,0')).toEqual(kept);

    // Commands that change pixels never reach past the active layer.
    selection.changeSelection(runtime, areaSelection({ left: 9, top: 0, width: 1, height: 1 }, Uint8Array.of(255)));
    await expect(selection.edit(runtime, {
      type: 'selection', action: 'delete', layerId: document.activeId, layerRevision: document.layerRevision
    })).rejects.toThrow('no pixels on the active layer');
  } finally {
    await dispose();
  }
});

it('accepts the selection after a feature edit and rejects it after a layer edit', async () => {
  const { runtime, document, receipt, dispose } = await start();
  try {
    const tile = new Uint8Array(TILE_BYTES).fill(255);
    document.commit([{ layerId: document.activeId, key: '0,0', before: undefined, after: tile }]);
    selection.changeSelection(runtime, areaSelection({ left: 0, top: 0, width: 1, height: 1 }, Uint8Array.of(255)));
    const { activeId: layerId, layerRevision } = document.state();
    const copy = { type: 'selection', action: 'copy', layerId, layerRevision } as const;

    document.setFeature('symmetry', { mode: 'vertical' });
    expect(document.state()).toMatchObject({ layerRevision, revision: layerRevision + 1 });
    await selection.edit(runtime, copy);
    expect([...(runtime.selection.clipboard?.tiles.values() ?? [])]).toHaveLength(1);

    document.commit([{ layerId, key: '0,0', before: tile, after: undefined }]);
    await expect(selection.edit(runtime, copy)).rejects.toThrow('The layer changed. Select the pixels again.');
    expect(receipt).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'selection', status: 'rejected' }));
  } finally {
    await dispose();
  }
});

it('moves the selection mask without a receipt or checkpoint when there are no pixels to move', async () => {
  const { runtime, document, post, receipt, dispose } = await start();
  const edit = vi.spyOn(selectionPixels, 'editSelection').mockResolvedValueOnce([]);
  try {
    document.commit([{ layerId: document.activeId, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }]);
    const layerRevision = document.layerRevision;
    selection.changeSelection(runtime, areaSelection({ left: 0, top: 0, width: 1, height: 1 }, Uint8Array.of(255)));
    await selection.edit(runtime, { type: 'selection', action: 'move', layerId: document.activeId, layerRevision, offset: { x: 2, y: 3 } });
    expect(post.mock.lastCall?.[0]).toMatchObject({
      type: 'selection', hasClipboard: false,
      selection: { selected: true, inverted: false, bounds: { left: 2, top: 3, right: 3, bottom: 4 } }
    });
    expect(document.layerRevision).toBe(layerRevision);
    expect(receipt).not.toHaveBeenCalled();
    expect(runtime.save.saveVersion).toBe(0);
  } finally {
    edit.mockRestore();
    await dispose();
  }
});

/** Runs the selection service with an owned timer and an independent raster document. */
async function start() {
  const renderer = createRendererDouble({ showsSelection: () => true });
  const post = vi.fn<(event: PaintEvent) => void>();
  const receipt = vi.fn();
  const { kernel, runtime } = kernelRuntime((event) => {
    post(event);
    if (event.type === 'receipt') {
      receipt(event.receipt);
    }
  });
  runtime.save.tileStore = await createMemoryStorage()('selection-test');
  runtime.frame.renderer = renderer;
  return { runtime, document: runtime.document, post, receipt, renderer, dispose: kernel.terminate };
}
