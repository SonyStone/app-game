import { createEffectCoverage } from '../effectCoverage';
import type { RuntimeState } from './runtimeState';
import { loadTile } from './storageService';

/** What an update of the coverage reads and writes. */
export type CoverageRuntime = Pick<RuntimeState, 'document' | 'effects' | 'emit' | 'frame' | 'save'>;
type EffectRuntime = CoverageRuntime & Pick<RuntimeState, 'clock' | 'enqueue' | 'stroke'>;

/**
 * Queues an update of where layer effects paint when the drawing changed since the last one. Runs between strokes, a
 * few milliseconds at a time, so that input and frames get their turn; until it is done the canvas shows the effects as
 * they were.
 */
export function scheduleEffects(runtime: EffectRuntime) {
  const { document, effects, enqueue, stroke } = runtime;
  if (effects.queued || stroke.strokeSession || effects.revision === document.layerRevision) {
    return;
  }

  if (!hasEffects(runtime)) {
    effects.revision = document.layerRevision;
    return;
  }

  effects.queued = true;
  enqueue({ kind: 'effects' });
}

/** Runs one part of the queued update and queues the next. */
export async function updateEffects(runtime: EffectRuntime) {
  const { clock, effects, stroke } = runtime;
  try {
    // The end of a stroke redraws the drawing, which queues the update again.
    if (!stroke.strokeSession) {
      const end = clock.now() + SLICE_MS;
      await update(runtime, () => clock.now() >= end);
    }
  } catch (error) {
    // Effects that cannot be covered stay as they are instead of failing over and over.
    effects.revision = runtime.document.layerRevision;
    throw error;
  } finally {
    effects.queued = false;
  }

  scheduleEffects(runtime);
}

/** Finishes the update at once, for an export or a settled view. May run inside a command, ahead of the queued one. */
export async function finishEffects(runtime: CoverageRuntime) {
  if (runtime.effects.revision !== runtime.document.layerRevision && hasEffects(runtime)) {
    await update(runtime);
  }
}

/** Whether the drawing has effects, or had them when it was last covered. */
function hasEffects({ document }: Pick<RuntimeState, 'document'>) {
  return document.effectCoverage.size > 0 || document.nodes.some((node) => node.effects?.length);
}

/** Runs after any update under way, whose tiles it would make again. */
function update(runtime: CoverageRuntime, pause?: () => boolean): Promise<void> {
  const { effects } = runtime;
  const work = effects.work.then(() => cover(runtime, pause));
  effects.work = work.catch(() => undefined);
  return work;
}

async function cover(runtime: CoverageRuntime, pause?: () => boolean) {
  const { document, effects, emit, frame } = runtime;
  const revision = document.layerRevision;
  effects.coverage ??= createEffectCoverage((data) => loadTile(runtime, data));
  const { changes, done, coverage } = await effects.coverage.update(document.nodes, document.linearBlending(), pause);
  if (done) {
    effects.revision = revision;
  }

  const replaced = document.setEffectCoverage(coverage);
  if (changes.length) {
    frame.renderer?.refreshTiles(changes);
  }

  if (replaced || changes.length) {
    emit({ frameDirty: true });
  }
}

/** How long one part of an update may take before the queue goes on; it ends with the block of tiles under way. */
const SLICE_MS = 8;
