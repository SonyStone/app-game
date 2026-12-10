import { kernelRuntime } from '../../tests/fixtures/kernelRuntime';
import { afterEach, expect, it, vi } from 'vitest';
import type { PaintStorage } from '../composition/contracts';
import { createMemoryStorage } from '../composition/memoryStorage';
import type { EditMilestone } from '../protocol';
import { createIntentClock } from '../intentLog/clock';
import { systemClock } from './context';
import * as storage from './storageService';
import { publishCommit } from './drawingState';
import type { BrushSession } from '../composition/contracts';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('debounces checkpoints and keeps edits made during a write unsaved until the next checkpoint', async () => {
  vi.useFakeTimers();
  const { runtime, save, document, transactions, milestones, finishFirstWrite, dispose } = await start();
  try {
    document.changeLayer({ type: 'add' });
    transactions.start('layer').complete('committed');
    publishCommit(runtime);
    await vi.advanceTimersByTimeAsync(200);

    document.changeLayer({ type: 'add' });
    transactions.start('layer').complete('committed');
    publishCommit(runtime);
    await vi.advanceTimersByTimeAsync(299);
    expect(save).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(storage.saveStatus(runtime)).toBe('saving');

    document.changeLayer({ type: 'add' });
    transactions.start('layer').complete('committed');
    publishCommit(runtime);
    finishFirstWrite();
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.saveStatus(runtime)).toBe('unsaved');
    expect((await storage.requireStore(runtime).load())?.nodes).toHaveLength(3);
    expect(milestones.filter(({ milestone }) => milestone === 'durable')).toMatchObject([
      { opId: 1, savedRevision: 2, saveVersion: 2 },
      { opId: 2, savedRevision: 2, saveVersion: 2 }
    ]);

    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(2);
    expect(storage.saveStatus(runtime)).toBe('saved');
    expect((await storage.requireStore(runtime).load())?.nodes).toHaveLength(4);
    expect(milestones.at(-1)).toMatchObject({ milestone: 'durable', opId: 3, savedRevision: 3, saveVersion: 3 });
  } finally {
    finishFirstWrite();
    await dispose();
  }
});

it('reports a failed checkpoint and certifies durability only after a successful retry', async () => {
  vi.useFakeTimers();
  const { runtime, save, document, transactions, milestones, finishFirstWrite, dispose } = await start();
  try {
    document.changeLayer({ type: 'add' });
    transactions.start('layer', 'edit').complete('committed');
    storage.markUnsaved(runtime);
    save.mockReset().mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(undefined);

    await expect(storage.save(runtime)).rejects.toThrow('disk full');
    expect(storage.saveStatus(runtime)).toBe('unsaved');
    expect(milestones.at(-1)).toMatchObject({
      milestone: 'durability-skipped', reason: 'failed', requestId: 'edit', savedRevision: 1, saveVersion: 1
    });
    expect(milestones.some(({ milestone }) => milestone === 'durable')).toBe(false);

    await storage.save(runtime);
    expect(milestones.at(-1)).toMatchObject({ milestone: 'durable', requestId: 'edit', savedRevision: 1, saveVersion: 1 });
  } finally {
    finishFirstWrite();
    await dispose();
  }
});

it('reschedules the dirty checkpoint after an import has finished', async () => {
  vi.useFakeTimers();
  const { runtime, save, finishFirstWrite, dispose } = await start();
  try {
    publishCommit(runtime);
    storage.beginImport(runtime);
    await vi.advanceTimersByTimeAsync(300);
    expect(save).not.toHaveBeenCalled();
    expect(storage.saveStatus(runtime)).toBe('unsaved');

    storage.endImport(runtime);
    finishFirstWrite();
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledTimes(1);
    expect(storage.saveStatus(runtime)).toBe('saved');
  } finally {
    finishFirstWrite();
    await dispose();
  }
});

it('postpones collection while drawing and stops every clock on disposal', async () => {
  vi.useFakeTimers();
  const { runtime, save, saveView, collect, finishFirstWrite, dispose, disposeRoot } = await start();
  runtime.stroke.strokeSession = {} as BrushSession;
  try {
    storage.scheduleCollect(runtime);
    await vi.advanceTimersByTimeAsync(5000);
    expect(collect).not.toHaveBeenCalled();

    runtime.stroke.strokeSession = undefined;
    storage.scheduleCollect(runtime);
    await vi.advanceTimersByTimeAsync(5000);
    expect(collect).toHaveBeenCalledTimes(1);

    publishCommit(runtime);
    storage.viewChanged(runtime);
    storage.scheduleCollect(runtime);
    disposeRoot();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).not.toHaveBeenCalled();
    expect(saveView).not.toHaveBeenCalled();
    expect(collect).toHaveBeenCalledTimes(1);

    storage.viewChanged(runtime);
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
  const { runtime, save, saveView, collect, folder, status, post, document, transactions, milestones,
    finishFirstWrite, dispose, disposeRoot } = await start();
  try {
    document.changeLayer({ type: 'add' });
    transactions.start('layer').complete('committed');
    publishCommit(runtime);
    await vi.advanceTimersByTimeAsync(300);
    expect(save).toHaveBeenCalledOnce();
    expect(runtime.save.pendingSaves).toBe(1);

    if (end === 'disposal') {
      disposeRoot();
    } else {
      document.changeLayer({ type: 'add' });
      transactions.start('layer').complete('committed');
      publishCommit(runtime);
      loseLease();
      await vi.advanceTimersByTimeAsync(0);
      expect(post).toHaveBeenLastCalledWith({ type: 'storage-lock', state: 'lost' });
      expect(milestones.filter(({ milestone }) => milestone === 'durability-skipped')).toMatchObject([
        { opId: 1, reason: 'lease-lost' }, { opId: 2, reason: 'lease-lost' }
      ]);
    }

    status.mockClear();
    folder.status.mockClear();
    storage.scheduleSave(runtime);
    storage.scheduleCollect(runtime);
    storage.viewChanged(runtime);
    finishFirstWrite();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runtime.save.pendingSaves).toBe(0);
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
  const { runtime, post, opened, dispose } = await start();
  try {
    expect(opened).toBe(false);
    expect(post).toHaveBeenLastCalledWith({ type: 'storage-lock', state: 'busy' });
    expect(runtime.save.tileStore).toBeUndefined();
    expect(() => storage.writeInitialCheckpoint(runtime)).toThrow('Paint storage is used before it was opened.');
  } finally {
    await dispose();
  }
});

it('polls folder progress every second on the injected clock and posts once after completion', async () => {
  const time = createIntentClock();
  const { runtime, folder, status, finishFirstWrite, dispose } = await start({ clock: time.clock });
  let finishFolder!: () => void;
  folder.idle.mockReturnValue(new Promise<void>((resolve) => { finishFolder = resolve; }));
  try {
    finishFirstWrite();
    await storage.save(runtime);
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
async function start(options: { clock?: typeof systemClock } = {}) {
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
  const milestones: EditMilestone[] = [];
  const { kernel, runtime } = kernelRuntime((event) => {
    post(event);
    if (event.type === 'state') {
      status(event);
    }
  }, { clock: options.clock, onMilestone: (event) => milestones.push(event) }, {
    storage: async () => ({ ...memory, durability: 'persistent', save, saveView, collect, folder })
  });
  const { document, transactions } = runtime;
  const opened = await storage.open(runtime, {});
  return {
    runtime, save, saveView, collect, document, transactions, milestones, finishFirstWrite, folder, status, post, opened,
    /** Stops persistence clocks without closing the underlying store so a blocked write can resolve. */
    disposeRoot: () => storage.stop(runtime),
    async dispose() {
      await kernel.terminate();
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
