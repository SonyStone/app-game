import { createRoot, onCleanup } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createTaskQueue } from '../asyncResult';
import { defaultCamera } from '../camera';
import type { PaintStorage } from '../composition/contracts';
import { createMemoryStorage } from '../composition/memoryStorage';
import { createDocument } from '../document';
import type { EditMilestone } from '../protocol';
import { createIntentClock } from '../intentLog/clock';
import { snapshotDocument } from '../storage';
import { systemClock } from './context';
import { createEditLifecycle } from './lifecycle';
import { createStorageService } from './storageService';
import { createEditTransactions } from './transactions';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('debounces checkpoints and keeps edits made during a write unsaved until the next checkpoint', async () => {
  vi.useFakeTimers();
  const { storage, save, document, transactions, milestones, finishFirstWrite, dispose } = await start();
  try {
    document.changeLayer({ type: 'add' });
    transactions.start('layer').complete('committed');
    storage.changed();
    await vi.advanceTimersByTimeAsync(200);

    document.changeLayer({ type: 'add' });
    transactions.start('layer').complete('committed');
    storage.changed();
    await vi.advanceTimersByTimeAsync(299);
    expect(save).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(storage.saveState()).toBe('saving');

    document.changeLayer({ type: 'add' });
    transactions.start('layer').complete('committed');
    storage.changed();
    finishFirstWrite();
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.saveState()).toBe('unsaved');
    expect((await storage.requireStore().load())?.nodes).toHaveLength(3);
    expect(milestones.filter(({ milestone }) => milestone === 'durable')).toMatchObject([
      { opId: 1, savedRevision: 2, saveVersion: 2 },
      { opId: 2, savedRevision: 2, saveVersion: 2 }
    ]);

    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(2);
    expect(storage.saveState()).toBe('saved');
    expect((await storage.requireStore().load())?.nodes).toHaveLength(4);
    expect(milestones.at(-1)).toMatchObject({ milestone: 'durable', opId: 3, savedRevision: 3, saveVersion: 3 });
  } finally {
    finishFirstWrite();
    await dispose();
  }
});

it('reports a failed checkpoint and certifies durability only after a successful retry', async () => {
  vi.useFakeTimers();
  const { storage, save, document, transactions, milestones, finishFirstWrite, dispose } = await start();
  try {
    document.changeLayer({ type: 'add' });
    transactions.start('layer', 'edit').complete('committed');
    storage.markUnsaved();
    save.mockReset().mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(undefined);

    await expect(storage.save()).rejects.toThrow('disk full');
    expect(storage.saveState()).toBe('unsaved');
    expect(milestones.at(-1)).toMatchObject({
      milestone: 'durability-skipped', reason: 'failed', requestId: 'edit', savedRevision: 1, saveVersion: 1
    });
    expect(milestones.some(({ milestone }) => milestone === 'durable')).toBe(false);

    await storage.save();
    expect(milestones.at(-1)).toMatchObject({ milestone: 'durable', requestId: 'edit', savedRevision: 1, saveVersion: 1 });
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
  const { storage, save, saveView, collect, finishFirstWrite, dispose, disposeRoot } = await start({ isDrawing: () => drawing });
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
    expect(saveView).not.toHaveBeenCalled();
    expect(collect).toHaveBeenCalledTimes(1);

    storage.viewChanged();
    await vi.advanceTimersByTimeAsync(300);
    expect(saveView).not.toHaveBeenCalled();
  } finally {
    finishFirstWrite();
    await dispose();
  }
});

it.each(['disposal', 'lease loss'] as const)('keeps storage clocks stopped when an in-flight save resolves after %s', async (end) => {
  vi.useFakeTimers();
  const loseLease = fakeStorageLock();
  const { storage, save, saveView, collect, folder, status, post, document, transactions, milestones,
    finishFirstWrite, dispose, disposeRoot } = await start();
  try {
    document.changeLayer({ type: 'add' });
    transactions.start('layer').complete('committed');
    storage.changed();
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledOnce();
    expect(storage.pendingSaves).toBe(1);

    if (end === 'disposal') {
      disposeRoot();
    } else {
      document.changeLayer({ type: 'add' });
      transactions.start('layer').complete('committed');
      storage.changed();
      loseLease();
      await vi.advanceTimersByTimeAsync(0);
      expect(post).toHaveBeenLastCalledWith({ type: 'storage-lock', state: 'lost' });
      expect(milestones.filter(({ milestone }) => milestone === 'durability-skipped')).toMatchObject([
        { opId: 1, reason: 'lease-lost' }, { opId: 2, reason: 'lease-lost' }
      ]);
    }

    status.mockClear();
    storage.scheduleSave();
    storage.scheduleCollect();
    storage.viewChanged();
    finishFirstWrite();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(storage.pendingSaves).toBe(0);
    expect(status).not.toHaveBeenCalled();
    expect(folder.status).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnce();
    expect(saveView).not.toHaveBeenCalled();
    expect(collect).not.toHaveBeenCalled();
    if (end === 'lease loss') {
      expect(milestones.some(({ milestone }) => milestone === 'durable')).toBe(false);
    }
  } finally {
    finishFirstWrite();
    await dispose();
  }
});

it('guards writes when a busy lease leaves the store unopened', async () => {
  vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new Error('Storage busy')) } });
  const { storage, post, opened, dispose } = await start();
  try {
    expect(opened).toBe(false);
    expect(post).toHaveBeenLastCalledWith({ type: 'storage-lock', state: 'busy' });
    expect(storage.store).toBeUndefined();
    expect(() => storage.writeInitialCheckpoint()).toThrow('Paint storage is used before it was opened.');
  } finally {
    await dispose();
  }
});

it('polls folder progress every second on the injected clock and posts once after completion', async () => {
  const time = createIntentClock();
  const { storage, folder, status, finishFirstWrite, dispose } = await start({ clock: time.clock });
  let finishFolder!: () => void;
  folder.idle.mockReturnValue(new Promise<void>((resolve) => { finishFolder = resolve; }));
  try {
    finishFirstWrite();
    await storage.save();
    status.mockClear();
    await time.advanceTo(999_999);
    expect(status).not.toHaveBeenCalled();
    await time.advanceTo(1_000_000);
    expect(status).toHaveBeenCalledOnce();
    await time.advanceTo(1_999_999);
    expect(status).toHaveBeenCalledOnce();
    await time.advanceTo(2_000_000);
    expect(status).toHaveBeenCalledTimes(2);
    finishFolder();
    await Promise.resolve();
    expect(status).toHaveBeenCalledTimes(3);
    await time.advanceTo(3_000_000);
    expect(status).toHaveBeenCalledTimes(3);
  } finally {
    await dispose();
  }
});

/** Uses an actual in-memory checkpoint with the first write held at its commit boundary. */
async function start(options: { isDrawing?: () => boolean; clock?: typeof systemClock } = {}) {
  const memory = await createMemoryStorage()('test');
  let finishFirstWrite!: () => void;
  const firstWrite = new Promise<void>((resolve) => { finishFirstWrite = resolve; });
  const save = vi.fn(memory.save).mockImplementationOnce(async (snapshot, handoff) => {
    await firstWrite;
    await memory.save(snapshot, handoff);
  });
  const collect = vi.fn(memory.collect);
  const saveView = vi.fn(memory.saveView);
  const status = vi.fn();
  const post = vi.fn();
  const folder = {
    open: async () => { throw new Error('No directory was linked.'); },
    save: vi.fn(), unlink: vi.fn(), access: vi.fn(), detach: vi.fn(),
    status: vi.fn(() => ({ name: 'Drawing', access: 'granted' as const, writing: true, pending: 1 })),
    idle: vi.fn(() => new Promise<void>(() => {}))
  } satisfies NonNullable<PaintStorage['folder']>;
  const document = createDocument();
  const milestones: EditMilestone[] = [];
  const transactions = createEditTransactions({
    revision: () => document.revision,
    post: vi.fn(),
    lifecycle: createEditLifecycle({
      identity: () => ({ generation: 5, ingressSeq: 3 }),
      enabled: () => true,
      post: (event) => milestones.push(event)
    })
  });
  const camera = defaultCamera();
  const queue = createTaskQueue();
  const { storage, dispose } = createRoot((dispose) => ({
    dispose,
    storage: createStorageService({
      document,
      transactions,
      onCleanup,
      clock: options.clock ?? systemClock,
      post,
      enqueue: (action) => { void queue.run(action); },
      background: async (action) => { await action(); }
    }, {
      openStorage: async () => ({ ...memory, durability: 'persistent', save, saveView, collect, folder }),
      camera: () => camera,
      snapshot: () => snapshotDocument(document.nodes, document.activeId, camera),
      renderer: () => undefined,
      isDrawing: options.isDrawing ?? (() => false),
      isEditingSelection: () => false,
      extraLiveTiles: () => [],
      replaceDrawing: vi.fn(async () => {}),
      status,
      scheduleDraw: vi.fn(),
      notifyChanged: vi.fn(),
      debugEnabled: () => false
    })
  }));
  const opened = await storage.open({});
  return {
    storage, save, saveView, collect, document, transactions, milestones, finishFirstWrite, folder, status, post, opened,
    /** Ends the service's owner, as runtime teardown does, without closing storage. */
    disposeRoot: dispose,
    async dispose() {
      dispose();
      storage.releaseLock();
      await storage.store?.close();
    }
  };
}

/** Rejects the lock request after the callback acquired it, as a takeover does in the browser. */
function fakeStorageLock() {
  let lose!: (reason: Error) => void;
  vi.stubGlobal('navigator', { locks: {
    request: (_name: string, _options: LockOptions, hold: () => Promise<void>) =>
      new Promise<void>((resolve, reject) => {
        lose = reject;
        void hold().then(resolve, reject);
      })
  } });
  return () => lose(new Error('Storage taken over'));
}
