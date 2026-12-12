import type { PaintStorage } from '../composition/contracts';
import { lockStorage, lockedStorage } from '../storageLock';
import type { EngineHandoff, snapshotDocument } from '../storage';
import type { TileData } from '../tilePixels';
import type { Command } from './context';
import { snapshot } from './drawingState';
import { requireStore, type RuntimeState } from './runtimeState';
import type { FolderPoll } from './phaseWork';

type OpenRuntime = Pick<RuntimeState, 'clock' | 'modules' | 'post' | 'save' | 'transactions'>;

/** Acquires storage before loading the last checkpoint. The caller continues renderer initialization. */
export async function open(runtime: OpenRuntime, command: Pick<Command<'init'>, 'storageName' | 'storageWaitMs' | 'takeOver'>) {
  const { post } = runtime;
  const saveState = runtime.save;
  const lifecycle = runtime.transactions.lifecycle;
  const name = command.storageName ?? 'paint-studio';
  saveState.storageLock = await lockStorage(name, {
    waitMs: command.storageWaitMs ?? storageLockWaitMs,
    takeOver: command.takeOver ?? false,
    onLost() {
      // Another engine has the drawing now; this one stops writing it.
      saveState.leaseLost = true;
      stop(runtime);
      lifecycle?.loseLease();
      post({ type: 'storage-lock', state: 'lost' });
    }
  });
  if (!saveState.storageLock) {
    post({ type: 'storage-lock', state: 'busy' });
    return false;
  }

  const lock = saveState.storageLock;
  const opened = await runtime.modules.storage(name);
  saveState.memoryStorage = opened.durability === 'memory';
  saveState.tileStore = lockedStorage(opened, lock.held);
  return { previous: await saveState.tileStore.load() };
}

/** Releases the lease before closing the store, including when initialization stopped before acquiring one. */
export function releaseLock(runtime: Pick<RuntimeState, 'save'>) {
  const saveState = runtime.save;
  saveState.storageLock?.release();
}

/** The initial checkpoint follows renderer preparation and does not advance the autosave version. */
export function writeInitialCheckpoint(runtime: Pick<RuntimeState, 'document' | 'save' | 'transactions' | 'view'>) {
  return writeCheckpoint(runtime, requireStore(runtime), snapshot(runtime), runtime.document.revision, runtime.save.saveVersion);
}

type CheckpointRuntime = SaveRuntime & Pick<RuntimeState, 'frame' | 'post'>;

/** Settles pending edits, writes a checkpoint and optionally returns the renderer's tool handoff. */
export async function checkpoint(runtime: CheckpointRuntime, command: Command<'checkpoint'>) {
  const { document, post, transactions } = runtime;
  await transactions.interrupt('checkpoint');
  clearScheduledSave(runtime);
  await save(runtime);
  post({
    type: 'checkpointed',
    ...(command.includeTools
      ? { tools: await runtime.frame.renderer!.snapshotTools(), historySource: document.historySourceSnapshot() }
      : {})
  });
}

type SaveRuntime = Pick<RuntimeState, 'clock' | 'document' | 'emit' | 'runClock' | 'save' | 'stroke' | 'transactions' | 'view'>;

/** Settles the current edit and replaces the debounced checkpoint with an immediate write. */
export async function saveCommand(runtime: SaveRuntime) {
  const { transactions } = runtime;
  await transactions.interrupt('save');
  clearScheduledSave(runtime);
  await save(runtime);
}

/** Marks a version dirty before a stroke commits, without scheduling a write during the stroke. */
export function markUnsaved(runtime: Pick<RuntimeState, 'save'>) {
  const saveState = runtime.save;
  saveState.saved = false;
  saveState.saveVersion++;
}

/** Forces a checkpoint attempt at the current version for an armed storage fault probe. */
export function invalidateCheckpoint({ save }: Pick<RuntimeState, 'save'>) {
  save.saved = false;
}

type SaveTimers = Pick<RuntimeState, 'clock' | 'save'>;

/** Suspends checkpoint writes and tile collection while a drawing is being staged. */
export function beginImport(runtime: SaveTimers) {
  const saveState = runtime.save;
  saveState.importing = true;
  pauseCollect(runtime);
}

type SaveSchedule = Pick<RuntimeState, 'clock' | 'enqueue' | 'save'>;

/** Allows checkpoint writes again and rearms the debounce if the drawing is dirty. */
export function endImport(runtime: SaveSchedule) {
  const saveState = runtime.save;
  saveState.importing = false;
  if (!saveState.saved) {
    scheduleSave(runtime);
  }
}

/** Cancels collection while an interaction may still stage or pin uncommitted tiles. */
export function pauseCollect(runtime: SaveTimers) {
  const { clock } = runtime;
  const saveState = runtime.save;
  clock.clearTimeout(saveState.collectTimer);
}

/** Cancels the debounced checkpoint before an explicit save or shutdown. */
export function clearScheduledSave(runtime: SaveTimers) {
  const { clock } = runtime;
  const saveState = runtime.save;
  clock.clearTimeout(saveState.saveTimer);
}

/** Stops persistence and its timers after lease loss or teardown. */
export function stop(runtime: SaveTimers) {
  const { clock } = runtime;
  const saveState = runtime.save;
  saveState.stopped = true;
  clearScheduledSave(runtime);
  clock.clearTimeout(saveState.viewTimer);
  saveState.viewTimer = undefined;
  pauseCollect(runtime);
  clock.clearTimeout(saveState.folderPoll?.timer);
  saveState.folderPoll = undefined;
}

/** Captures pixels of a large edit, flushing about every 8 MiB to bound retained RAM. */
export async function stage(runtime: Pick<RuntimeState, 'save'>, pixels: Uint8Array, pending?: Set<TileData>) {
  const store = requireStore(runtime);
  const ref = store.capture(pixels);
  pending?.add(ref);
  if (store.stats().dirtyBytes >= stagedFlushBytes) {
    await store.flush();
  }

  return ref;
}

/** Supplies a tile version's bytes from local memory or storage. */
export async function loadTile(runtime: Pick<RuntimeState, 'save'>, data: TileData) {
  return data instanceof Uint8Array ? data : await requireStore(runtime).read(data);
}

type LiveTilesRuntime = Pick<RuntimeState, 'document' | 'edit' | 'middleware' | 'selection'>;

/** Lists tile versions pinned by document history, clipboard, staging and middleware. */
export function liveTiles(runtime: LiveTilesRuntime) {
  const { document } = runtime;
  return [...document.snapshots(), ...runtime.edit.stagedLayerTiles,
    ...(runtime.selection.clipboard?.tiles.values() ?? []), ...(runtime.middleware?.pinnedTiles?.() ?? [])];
}

/** Writes a checkpoint, with a `handoff` for the next engine when this one hands the drawing over. */
export async function save(runtime: SaveRuntime, handoff?: () => Promise<EngineHandoff>) {
  const { document } = runtime;
  const saveState = runtime.save;
  if (saveState.stopped || runtime.stroke.strokeSession !== undefined || saveState.importing) {
    return;
  }

  const store = requireStore(runtime);
  const version = saveState.saveVersion;
  const revision = document.revision;
  document.persist(store.capture);
  saveState.pendingSaves++;
  runtime.emit({ statusChanged: true });
  try {
    await writeCheckpoint(runtime, store, snapshot(runtime), revision, version, handoff);
    if (saveState.stopped) {
      return;
    }

    saveState.savedVersion = Math.max(saveState.savedVersion, version);
    saveState.saved = saveState.savedVersion === saveState.saveVersion && !runtime.stroke.strokeSession;
    scheduleCollect(runtime);
    reportFolder(runtime);
  } catch (error) {
    if (!saveState.stopped) {
      throw error;
    }
  } finally {
    saveState.pendingSaves--;
    if (!saveState.stopped) {
      runtime.emit({ statusChanged: true });
    }
  }
}

/** Reports only the checkpoint that was passed to storage, even if a later edit lands while it writes. */
async function writeCheckpoint(
  runtime: Pick<RuntimeState, 'save' | 'transactions'>,
  store: PaintStorage,
  snapshot: ReturnType<typeof snapshotDocument>,
  revision: number,
  version: number,
  handoff?: () => Promise<EngineHandoff>
) {
  const lifecycle = runtime.transactions.lifecycle;
  const saveState = runtime.save;
  const checkpoint = lifecycle?.captureSave(revision, version);
  try {
    const checkpointHandoff = handoff ? await handoff() : undefined;
    if (saveState.stopped) {
      lifecycle?.completeSave(checkpoint, saveState.leaseLost ? 'lease-lost' : 'closed');
      return;
    }

    await store.save(snapshot, checkpointHandoff);
  } catch (error) {
    lifecycle?.completeSave(checkpoint, saveState.leaseLost ? 'lease-lost' : 'failed');
    throw error;
  }
  lifecycle?.completeSave(checkpoint, saveState.leaseLost ? 'lease-lost' : saveState.memoryStorage ? 'memory' : undefined);
}

/** While the drawing's folder is being written, reports its progress every second, and once more when done. */
function reportFolder(runtime: Pick<RuntimeState, 'clock' | 'runClock' | 'save'>) {
  const { runClock } = runtime;
  const saveState = runtime.save;
  if (saveState.stopped) {
    return;
  }

  const folder = requireStore(runtime).folder;
  if (!folder?.status()?.writing || saveState.folderPoll) {
    return;
  }

  const poll: FolderPoll = {};
  saveState.folderPoll = poll;
  pollFolder(runtime, poll);
  void folder.idle().then(() => {
    runClock({ kind: 'folder-progress', poll, done: true });
  });
}

/** Reports a poll or completion only while its folder write still owns the clock. */
export function folderProgress(runtime: Pick<RuntimeState, 'clock' | 'emit' | 'runClock' | 'save'>, poll: FolderPoll, done: boolean) {
  const { clock, save } = runtime;
  if (save.folderPoll !== poll) {
    return;
  }

  if (done) {
    clock.clearTimeout(poll.timer);
    save.folderPoll = undefined;
  } else {
    pollFolder(runtime, poll);
  }

  runtime.emit({ statusChanged: true });
}

function pollFolder({ clock, runClock }: Pick<RuntimeState, 'clock' | 'runClock'>, poll: FolderPoll) {
  poll.timer = clock.setTimeout(() => runClock({ kind: 'folder-progress', poll, done: false }), 1000);
}

/** Collects unreachable tile versions after edits settle; strokes, imports and selection edits postpone it. */
export function scheduleCollect(runtime: Pick<RuntimeState, 'clock' | 'runClock' | 'save'>) {
  const { clock, runClock } = runtime;
  const saveState = runtime.save;
  const store = saveState.tileStore;
  if (saveState.stopped || !store) {
    return;
  }

  clock.clearTimeout(saveState.collectTimer);
  saveState.collectTimer = clock.setTimeout(() => runClock({ kind: 'collect' }), collectDelay);
}

type CollectRuntime = LiveTilesRuntime & Pick<RuntimeState, 'background' | 'save' | 'stroke'>;

/** Starts a background collection with live tiles read inside the storage transaction. */
export function collect(runtime: CollectRuntime) {
  const { background, save, selection, stroke } = runtime;
  const store = save.tileStore;
  if (store && !save.stopped && !stroke.strokeSession && !save.importing && !selection.editingSelection) {
    startWrite(runtime, background(() => store.collect(() => liveTiles(runtime))));
  }
}

/** Autosaves once input has paused for `saveDelay`; a later change restarts the delay. */
export function scheduleSave(runtime: SaveSchedule) {
  const { clock, enqueue } = runtime;
  const saveState = runtime.save;
  if (saveState.stopped) {
    return;
  }

  clock.clearTimeout(saveState.saveTimer);
  saveState.saveTimer = clock.setTimeout(() => enqueue({ kind: 'autosave' }), saveDelay);
}

type AutosaveRuntime = SaveRuntime & Pick<RuntimeState, 'background' | 'middleware'>;

/** Starts the due checkpoint in queue order. Its write can finish while later commands run. */
export function autosave(runtime: AutosaveRuntime) {
  if (!runtime.save.saved) {
    startWrite(runtime, runtime.background(() => save(runtime)));
  }
}

/** Persists navigation in the small view record, without a full checkpoint or marking the drawing unsaved. */
export function viewChanged(runtime: SaveSchedule) {
  const { clock, enqueue } = runtime;
  const saveState = runtime.save;
  if (saveState.stopped) {
    return;
  }

  clock.clearTimeout(saveState.viewTimer);
  const timer = clock.setTimeout(() => enqueue({ kind: 'save-view', timer }), 300);
  saveState.viewTimer = timer;
}

type PersistViewRuntime = Pick<RuntimeState, 'background' | 'clock' | 'middleware' | 'save' | 'view'>;

/** Writes only the camera update that still owns the debounce. */
export function persistView(runtime: PersistViewRuntime, timer: NonNullable<RuntimeState['save']['viewTimer']>) {
  if (runtime.save.viewTimer === timer && runtime.save.tileStore) {
    startWrite(runtime, runtime.background(() => saveView(runtime)));
  }
}

/** Starts the write for the latest camera and invalidates the queued debounce callback. */
export async function saveView(runtime: Pick<RuntimeState, 'clock' | 'save' | 'view'>) {
  const { clock } = runtime;
  const saveState = runtime.save;
  clock.clearTimeout(saveState.viewTimer);
  saveState.viewTimer = undefined;
  if (!saveState.stopped) {
    await requireStore(runtime).saveView(runtime.view.camera);
  }
}

/** Registers an already-started write with middleware that can wait for storage to settle. */
export function startWrite(runtime: Pick<RuntimeState, 'middleware'>, pending: Promise<void>) {
  runtime.middleware?.onWriteStarted?.(pending);
  return pending;
}

/** Autosave waits for this pause after a change, so consecutive strokes share one checkpoint. */
const saveDelay = 300;

/** Garbage collection of old tile versions waits this long after a save or selection edit. */
const collectDelay = 5000;

/** How long a starting engine waits for the storage, while an engine replaced by a reload saves and closes. */
const storageLockWaitMs = 5000;

/** Selection edits and imports flush captured tiles to IndexedDB once this many bytes are pending. */
const stagedFlushBytes = 8 * 1048576;
