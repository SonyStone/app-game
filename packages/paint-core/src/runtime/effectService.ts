import { TILE_SIZE } from '../brush';
import { createEffectCoverage } from '../effectCoverage';
import { viewBounds } from '../layersInView';
import { tileCoordinates } from '../tilePixels';
import type { CoverageTarget, RuntimeState } from './runtimeState';
import { loadTile } from './storageService';

/** What an update of the coverage reads and writes. */
export type CoverageRuntime = Pick<RuntimeState, 'document' | 'edit' | 'effects' | 'emit' | 'frame' | 'save' | 'view'>;
type EffectRuntime = CoverageRuntime & Pick<RuntimeState, 'clock' | 'enqueue' | 'stroke'>;

/**
 * Queues an update of where layer effects paint when the drawing changed since the last one, or when effects are being
 * dragged. Runs between strokes, a few milliseconds at a time, so that input and frames get their turn; until it is
 * done the canvas shows the effects as they were.
 */
export function scheduleEffects(runtime: EffectRuntime) {
  const { effects, enqueue, stroke } = runtime;
  const latest = latestTarget(runtime);
  if (effects.queued || stroke.strokeSession || sameTarget(effects.covered, latest)) {
    return;
  }

  if (!hasEffects(runtime)) {
    effects.covered = latest;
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
    effects.covered = latestTarget(runtime);
    throw error;
  } finally {
    effects.queued = false;
  }

  scheduleEffects(runtime);
}

/** Finishes the update at once, for an export or a settled view. May run inside a command, ahead of the queued one. */
export async function finishEffects(runtime: CoverageRuntime) {
  while (hasEffects(runtime) && !sameTarget(runtime.effects.covered, latestTarget(runtime))) {
    await update(runtime);
  }
}

/** Ends a preview of effects and finishes the coverage of the drawing's own, for an export. */
export async function finishOwnEffects(runtime: CoverageRuntime) {
  runtime.edit.effectPreview = undefined;
  await finishEffects(runtime);
}

/** The preview of effects while the drawing it was made for has not changed. */
export function currentEffectPreview({ document, edit }: Pick<RuntimeState, 'document' | 'edit'>) {
  return edit.effectPreview?.revision === document.layerRevision ? edit.effectPreview : undefined;
}

/** Whether the drawing has effects, or had them when it was last covered. */
function hasEffects({ document }: Pick<RuntimeState, 'document'>) {
  return document.effectCoverage.size > 0 || document.nodes.some((node) => node.effects?.length);
}

function latestTarget(runtime: Pick<RuntimeState, 'document' | 'edit'>): CoverageTarget {
  return { revision: runtime.document.layerRevision, preview: currentEffectPreview(runtime) };
}

function sameTarget(a: CoverageTarget | undefined, b: CoverageTarget) {
  return a?.revision === b.revision && a.preview === b.preview;
}

/** Runs after any update under way, whose tiles it would make again. */
function update(runtime: CoverageRuntime, pause?: () => boolean): Promise<void> {
  const { effects } = runtime;
  const work = effects.work.then(() => cover(runtime, pause));
  effects.work = work.catch(() => undefined);
  return work;
}

async function cover(runtime: CoverageRuntime, pause?: () => boolean) {
  const { document, effects, emit, frame, view } = runtime;
  // A drag brings new settings faster than a large layer is covered: what is in view is finished with some of them
  // before the latest are taken, so that the canvas follows the drag.
  const { target } = effects;
  const latest = latestTarget(runtime);
  const current = target && !target.shows && target.revision === latest.revision ? target : { ...latest, shows: false };
  effects.target = current;
  effects.coverage ??= createEffectCoverage((data) => loadTile(runtime, data));
  const { left, top, width, height } = viewBounds(view.camera, view.size);
  const first = (key: string) => {
    const [x, y] = tileCoordinates(key);
    return (
      (x + 1) * TILE_SIZE > left &&
      x * TILE_SIZE < left + width &&
      (y + 1) * TILE_SIZE > top &&
      y * TILE_SIZE < top + height
    );
  };
  const { changes, firstDone, done, coverage } = await effects.coverage.update(
    current.preview?.nodes ?? document.nodes,
    document.linearBlending(),
    { pause, first }
  );
  current.shows = firstDone;
  if (done) {
    effects.covered = { revision: current.revision, preview: current.preview };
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
