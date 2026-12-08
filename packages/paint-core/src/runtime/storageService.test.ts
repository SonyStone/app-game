import { createRoot, onCleanup } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createTaskQueue } from '../asyncResult';
import { defaultCamera } from '../camera';
import { createMemoryStorage } from '../composition/memoryStorage';
import { createDocument } from '../document';
import { snapshotDocument } from '../storage';
import { createStorageService } from './storageService';
import { createEditTransactions } from './transactions';

afterEach(() => {
  vi.useRealTimers();
});

it('debounces checkpoints and keeps edits made during a write unsaved until the next checkpoint', async () => {
  vi.useFakeTimers();
  const { storage, save, document, finishFirstWrite, dispose } = await start();
  try {
    document.changeLayer({ type: 'add' });
    storage.changed();
    await vi.advanceTimersByTimeAsync(200);

    document.changeLayer({ type: 'add' });
    storage.changed();
    await vi.advanceTimersByTimeAsync(299);
    expect(save).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(storage.saveState()).toBe('saving');

    document.changeLayer({ type: 'add' });
    storage.changed();
    finishFirstWrite();
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.saveState()).toBe('unsaved');
    expect((await storage.requireStore().load())?.nodes).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(2);
    expect(storage.saveState()).toBe('saved');
    expect((await storage.requireStore().load())?.nodes).toHaveLength(4);
  } finally {
    finishFirstWrite();
    await dispose();
  }
});

it('reschedules the dirty checkpoint after an import has finished', async () => {
  vi.useFakeTimers();
  const { storage, save, finishFirstWrite, dispose } = await start();
  try {
    storage.changed();
    storage.beginImport();
    await vi.advanceTimersByTimeAsync(300);
    expect(save).not.toHaveBeenCalled();
    expect(storage.saveState()).toBe('unsaved');

    storage.endImport();
    finishFirstWrite();
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(1);
    expect(storage.saveState()).toBe('saved');
  } finally {
    finishFirstWrite();
    await dispose();
  }
});

it('postpones collection while drawing and stops every clock on disposal', async () => {
  vi.useFakeTimers();
  let drawing = true;
  const { storage, save, collect, finishFirstWrite, dispose, disposeRoot } = await start({ isDrawing: () => drawing });
  try {
    storage.scheduleCollect();
    await vi.advanceTimersByTimeAsync(5000);
    expect(collect).not.toHaveBeenCalled();

    drawing = false;
    storage.scheduleCollect();
    await vi.advanceTimersByTimeAsync(5000);
    expect(collect).toHaveBeenCalledTimes(1);

    storage.changed();
    storage.viewChanged();
    storage.scheduleCollect();
    disposeRoot();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).not.toHaveBeenCalled();
    expect(collect).toHaveBeenCalledTimes(1);
  } finally {
    finishFirstWrite();
    await dispose();
  }
});

/** Uses an actual in-memory checkpoint with the first write held at its commit boundary. */
async function start(options: { isDrawing?: () => boolean } = {}) {
  const memory = await createMemoryStorage()('test');
  let finishFirstWrite!: () => void;
  const firstWrite = new Promise<void>((resolve) => { finishFirstWrite = resolve; });
  const save = vi.fn(memory.save).mockImplementationOnce(async (snapshot, handoff) => {
    await firstWrite;
    await memory.save(snapshot, handoff);
  });
  const collect = vi.fn(memory.collect);
  const document = createDocument();
  const camera = defaultCamera();
  const queue = createTaskQueue();
  const { storage, dispose } = createRoot((dispose) => ({
    dispose,
    storage: createStorageService({
      document,
      transactions: createEditTransactions({ revision: () => document.revision, post: vi.fn() }),
      onCleanup,
      post: vi.fn(),
      enqueue: (action) => { void queue.run(action); },
      background: async (action) => { await action(); }
    }, {
      openStorage: async () => ({ ...memory, save, collect }),
      camera: () => camera,
      snapshot: () => snapshotDocument(document.nodes, document.activeId, camera),
      renderer: () => undefined,
      isDrawing: options.isDrawing ?? (() => false),
      isEditingSelection: () => false,
      extraLiveTiles: () => [],
      replaceDrawing: vi.fn(async () => {}),
      status: vi.fn(),
      scheduleDraw: vi.fn(),
      notifyChanged: vi.fn(),
      debugEnabled: () => false
    })
  }));
  await storage.open({});
  return {
    storage, save, collect, document, finishFirstWrite,
    /** Ends the service's owner, as runtime teardown does, without closing storage. */
    disposeRoot: dispose,
    async dispose() {
      dispose();
      storage.releaseLock();
      await storage.requireStore().close();
    }
  };
}
