import { paintDebugEnabled } from '../paintDebugEnabled';
import type { Camera } from '../camera';
import type { PaintRenderer, PaintStorage } from '../composition/contracts';
import type { StateEvent } from '../protocol';
import { lockStorage, lockedStorage, type StorageLock } from '../storageLock';
import type { EngineHandoff, restoreDocument, snapshotDocument } from '../storage';
import type { TileData } from '../tilePixels';
import type { Command, RuntimeContext } from './context';
import type { EditTransaction } from './transactions';

type StorageDependencies = {
  openStorage: RuntimeContext['modules']['storage'];
  camera: () => Camera;
  snapshot: () => ReturnType<typeof snapshotDocument>;
  renderer: () => PaintRenderer | undefined;
  isDrawing: () => boolean;
  isEditingSelection: () => boolean;
  extraLiveTiles: () => Iterable<TileData>;
  replaceDrawing: (next: ReturnType<typeof restoreDocument>, op: EditTransaction) => Promise<void>;
  status: () => void;
  scheduleDraw: () => void;
  notifyChanged: () => void;
  debugEnabled: () => boolean;
};

/** Owns the storage lease, checkpoint versions and the autosave, view and collection clocks. */
export function createStorageService(
  { document, post, enqueue, background, onCleanup, transactions, clock }: Pick<RuntimeContext,
    'document' | 'post' | 'enqueue' | 'background' | 'onCleanup' | 'transactions' | 'clock'>,
  deps: StorageDependencies
) {
  const { status, scheduleDraw } = deps;
  const { lifecycle } = transactions;
  let tileStore: PaintStorage | undefined;
  let memoryStorage = false;
  let storageLock: StorageLock | undefined;
  let stopped = false;
  let leaseLost = false;
  let importing = false;
  let saved = true;
  let saveVersion = 0;
  let savedVersion = 0;
  let pendingSaves = 0;
  let saveTimer: ReturnType<typeof clock.setTimeout> | undefined;
  let viewTimer: ReturnType<typeof clock.setTimeout> | undefined;
  let collectTimer: ReturnType<typeof clock.setTimeout> | undefined;
  type FolderPoll = { timer?: ReturnType<typeof clock.setTimeout> };
  let folderPoll: FolderPoll | undefined;
  const pendingWrites = paintDebugEnabled ? new Set<Promise<void>>() : undefined;

  onCleanup(stop);

  return {
    /** The lease-wrapped store; undefined until opening succeeds, and after a busy lock. */
    get store(): PaintStorage | undefined { return tileStore; },
    requireStore,
    get importing() { return importing; },
    get saved() { return saved; },
    get pendingSaves() { return pendingSaves; },
    /** The visible save status includes an in-progress stroke before it commits pixels. */
    saveState,
    open, releaseLock, checkpoint, saveCommand, save, clearScheduledSave, changed, markUnsaved, viewChanged,
    beginImport, endImport, scheduleSave, pauseCollect, scheduleCollect, stage, loadTile, folder,
    /** The initial checkpoint bypasses autosave state and follows renderer preparation. */
    writeInitialCheckpoint: () => writeCheckpoint(requireStore(), deps.snapshot(), document.revision, saveVersion),
    ...(paintDebugEnabled ? {
      debugWrites: {
        idle: () => Promise.all(pendingWrites ?? []),
        hasPendingView: () => viewTimer !== undefined,
        saveView: () => trackWrite(saveView()),
        track: trackWrite,
        markUnsaved: () => { saved = false; }
      }
    } : {})
  }

  /** The opened store, for work that only runs after initialization; throws before opening succeeds. */
  function requireStore() {
    if (!tileStore) {
      throw new Error('Paint storage is used before it was opened.');
    }

    return tileStore;
  }

  /** Acquires storage before loading the last checkpoint. The caller continues renderer initialization. */
  async function open(command: Pick<Command<'init'>, 'storageName' | 'storageWaitMs' | 'takeOver'>) {
    const name = command.storageName ?? 'paint-studio';
    storageLock = await lockStorage(name, {
      waitMs: command.storageWaitMs ?? storageLockWaitMs,
      takeOver: command.takeOver ?? false,
      onLost() {
        // Another engine has the drawing now; this one stops writing it.
        leaseLost = true;
        stop();
        lifecycle?.loseLease();
        post({ type: 'storage-lock', state: 'lost' });
      }
    });
    if (!storageLock) {
      post({ type: 'storage-lock', state: 'busy' });
      return false;
    }

    const lock = storageLock;
    const opened = await deps.openStorage(name);
    memoryStorage = opened.durability === 'memory';
    tileStore = lockedStorage(opened, lock.held);
    return { previous: await tileStore.load() };
  }

  /** Releases the lease before closing the store, including when initialization stopped before acquiring one. */
  function releaseLock() {
    storageLock?.release();
  }

  function saveState(): StateEvent['saveState'] {
    return deps.isDrawing() ? 'unsaved' : pendingSaves > 0 ? 'saving' : saved ? 'saved' : 'unsaved';
  }

  async function checkpoint(command: Command<'checkpoint'>) {
    await transactions.interrupt('checkpoint');
    clearScheduledSave();
    await save();
    post({
      type: 'checkpointed',
      ...(command.includeTools
        ? { tools: await deps.renderer()!.snapshotTools(), historySource: document.historySourceSnapshot() }
        : {})
    });
  }

  async function saveCommand() {
    await transactions.interrupt('save');
    clearScheduledSave();
    await save();
  }

  /** Marks a version dirty before a stroke commits, without scheduling a write during the stroke. */
  function markUnsaved() {
    saved = false;
    saveVersion++;
  }

  /** Captures committed tiles before reporting the change and scheduling persistence. */
  function changed() {
    markUnsaved();
    document.persist(requireStore().capture);
    status();
    scheduleSave();
    scheduleDraw();
    deps.notifyChanged();
  }

  function beginImport() {
    importing = true;
    pauseCollect();
  }

  function endImport() {
    importing = false;
    if (!saved) {
      scheduleSave();
    }
  }

  function pauseCollect() {
    clock.clearTimeout(collectTimer);
  }

  function clearScheduledSave() {
    clock.clearTimeout(saveTimer);
  }

  function stop() {
    stopped = true;
    clearScheduledSave();
    clock.clearTimeout(viewTimer);
    viewTimer = undefined;
    pauseCollect();
    clock.clearTimeout(folderPoll?.timer);
    folderPoll = undefined;
  }

  /** Captures pixels of a large edit, flushing about every 8 MiB to bound retained RAM. */
  async function stage(pixels: Uint8Array, pending?: Set<TileData>) {
    const store = requireStore();
    const ref = store.capture(pixels);
    pending?.add(ref);
    if (store.stats().dirtyBytes >= stagedFlushBytes) {
      await store.flush();
    }

    return ref;
  }

  /** Supplies a tile version's bytes from local memory or storage. */
  async function loadTile(data: TileData) {
    return data instanceof Uint8Array ? data : await requireStore().read(data);
  }

  async function folder(command: Command<'folder'>, requestId?: string) {
    if (command.action === 'open') {
      await transactions.run('import', (op) => openFolder(command.directory, op), requestId);
      scheduleDraw();
      return false; // The replacement transaction reports whether it committed.
    }

    const folder = requireStore().folder;
    if (!folder) {
      throw new Error('This storage cannot keep drawings in folders.');
    }

    let updated: boolean;
    if (command.action === 'save') {
      await folder.save(command.directory);
      changed();
      updated = true;
    } else if (command.action === 'unlink') {
      updated = await folder.unlink(liveTiles);
    } else {
      updated = await folder.access();
    }

    scheduleDraw();
    return updated;
  }

  async function openFolder(directory: FileSystemDirectoryHandle, op: EditTransaction) {
    const folder = requireStore().folder;
    if (!folder) {
      throw new Error('This storage cannot keep drawings in folders.');
    }

    beginImport();
    try {
      await deps.replaceDrawing(await folder.open(directory), op);
    } finally {
      endImport();
    }
  }

  function liveTiles() {
    return [...document.snapshots(), ...deps.extraLiveTiles()];
  }

  /** Writes a checkpoint, with a `handoff` for the next engine when this one hands the drawing over. */
  async function save(handoff?: () => Promise<EngineHandoff>) {
    if (stopped || deps.isDrawing() || importing) {
      return;
    }

    const store = requireStore();
    const version = saveVersion;
    const revision = document.revision;
    document.persist(store.capture);
    pendingSaves++;
    status();
    try {
      await writeCheckpoint(store, deps.snapshot(), revision, version, handoff);
      if (stopped) {
        return;
      }

      savedVersion = Math.max(savedVersion, version);
      saved = savedVersion === saveVersion && !deps.isDrawing();
      scheduleCollect();
      reportFolder();
    } catch (error) {
      if (!stopped) {
        throw error;
      }
    } finally {
      pendingSaves--;
      if (!stopped) {
        status();
      }
    }
  }

  /** Reports only the checkpoint that was passed to storage, even if a later edit lands while it writes. */
  async function writeCheckpoint(
    store: PaintStorage,
    snapshot: ReturnType<typeof snapshotDocument>,
    revision: number,
    version: number,
    handoff?: () => Promise<EngineHandoff>
  ) {
    const complete = lifecycle?.captureSave(revision, version);
    try {
      const checkpointHandoff = handoff ? await handoff() : undefined;
      if (stopped) {
        complete?.(leaseLost ? 'lease-lost' : 'closed');
        return;
      }

      await store.save(snapshot, checkpointHandoff);
    } catch (error) {
      complete?.(leaseLost ? 'lease-lost' : 'failed');
      throw error;
    }
    complete?.(leaseLost ? 'lease-lost' : memoryStorage ? 'memory' : undefined);
  }

  /** While the drawing's folder is being written, reports its progress every second, and once more when done. */
  function reportFolder() {
    if (stopped) {
      return;
    }

    const folder = requireStore().folder;
    if (!folder?.status()?.writing || folderPoll) {
      return;
    }

    const poll: FolderPoll = {};
    folderPoll = poll;
    poll.timer = clock.setTimeout(tick, 1000);
    void folder.idle().then(() => {
      // Disposal and lease loss clear the timer; a stopped runtime posts no more state.
      if (folderPoll !== poll) {
        return;
      }

      clock.clearTimeout(poll.timer);
      folderPoll = undefined;
      status();
    });

    function tick() {
      if (folderPoll === poll) {
        poll.timer = clock.setTimeout(tick, 1000);
        status();
      }
    }
  }

  /** Collects unreachable tile versions after edits settle; strokes, imports and selection edits postpone it. */
  function scheduleCollect() {
    const store = tileStore;
    if (stopped || !store) {
      return;
    }

    clock.clearTimeout(collectTimer);
    collectTimer = clock.setTimeout(() => {
      if (!deps.isDrawing() && !importing && !deps.isEditingSelection()) {
        trackWrite(background(() => store.collect(liveTiles)));
      }
    }, collectDelay);
  }

  /** Autosaves once input has paused for `saveDelay`; a later change restarts the delay. */
  function scheduleSave() {
    if (stopped) {
      return;
    }

    clock.clearTimeout(saveTimer);
    saveTimer = clock.setTimeout(() => {
      enqueue(async () => {
        if (!saved) {
          trackWrite(background(save));
        }
      });
    }, saveDelay);
  }

  /** Persists navigation in the small view record, without a full checkpoint or marking the drawing unsaved. */
  function viewChanged() {
    if (stopped) {
      return;
    }

    clock.clearTimeout(viewTimer);
    const timer = clock.setTimeout(() => {
      enqueue(async () => {
        if (viewTimer === timer && tileStore) {
          trackWrite(background(saveView));
        }
      });
    }, 300);
    viewTimer = timer;
  }

  /** Starts the write for the latest camera and invalidates the queued debounce callback. */
  async function saveView() {
    clock.clearTimeout(viewTimer);
    viewTimer = undefined;
    if (!stopped) {
      await requireStore().saveView(deps.camera());
    }
  }

  /** Tracks storage work that can outlive a command or a probe deadline. */
  function trackWrite(pending: Promise<void>) {
    if (paintDebugEnabled && deps.debugEnabled() && pendingWrites) {
      pendingWrites.add(pending);
      const done = () => pendingWrites.delete(pending);
      void pending.then(done, done);
    }

    return pending;
  }
}

/** Autosave waits for this pause after a change, so consecutive strokes share one checkpoint. */
const saveDelay = 300;

/** Garbage collection of old tile versions waits this long after a save or selection edit. */
const collectDelay = 5000;

/** How long a starting engine waits for the storage, while an engine replaced by a reload saves and closes. */
const storageLockWaitMs = 5000;

/** Selection edits and imports flush captured tiles to IndexedDB once this many bytes are pending. */
const stagedFlushBytes = 8 * 1048576;
