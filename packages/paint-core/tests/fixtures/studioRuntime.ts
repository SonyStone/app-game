import { createBrushResources } from '@app-game/abr-paint/resources';
import { onTestFinished, vi } from 'vitest';
import { abrBrush } from '../../src/composition/abrBrushEngine';
import { createAbrProcessor } from '../../src/composition/abrStrokeProcessor';
import type { PaintStorage, RendererFactory } from '../../src/composition/contracts';
import type { DocumentEdit } from '../../src/composition/documentEdit';
import { roundBrush } from '../../src/composition/roundBrushEngine';
import { symmetryFeature } from '../../src/composition/symmetryFeature';
import { createDocument } from '../../src/document';
import { createPaintRuntime } from '../../src/paintRuntime';
import type { PaintCommand, PaintEvent } from '../../src/protocol';
import { studioProcessors } from '../../src/strokeProcessors';

/**
 * Starts the headless runtime with a Studio-like recipe (paged document, stroke processors, the round and ABR engines
 * and the symmetry feature) and a renderer and storage supplied by the test, and records the events it posts. The
 * runtime is terminated when the test ends. `edits` installs document edits, none by default. Unlike Studio it has no
 * id allocator, observers or ribbon solver, and `selectEngine` never picks `abr`.
 *
 * `renderer` is either a ready double or a factory that also receives the device-loss callback and renderer options.
 */
export function startStudioRuntime(options: {
  renderer: object | ((...args: Parameters<RendererFactory>) => Promise<object>);
  storage: object;
  edits?: DocumentEdit[];
}) {
  const events = createEventLog();
  const createRenderer = (
    typeof options.renderer === 'function' ? options.renderer : async () => options.renderer
  ) as RendererFactory;
  const createStorage = (async () => options.storage) as unknown as (name: string) => Promise<PaintStorage>;
  const application = createPaintRuntime(events.push, () => {}, {
    document: (options) => createDocument({ ...options, paged: true }),
    storage: createStorage,
    renderer: createRenderer,
    processors: { ...studioProcessors, abr: createAbrProcessor },
    selectProcessor: (brush) => (brush.engine?.id === 'abr' && brush.stroke.mode !== 'none' ? 'abr' : brush.stroke.mode),
    engines: {
      [roundBrush.id]: roundBrush.engine,
      eraser: roundBrush.engine,
      [abrBrush.id]: abrBrush.engine
    },
    selectEngine: (brush) => (brush.tool === 'eraser' ? 'eraser' : 'round'),
    resources: createBrushResources,
    features: [symmetryFeature],
    edits: options.edits ?? []
  });
  // Shutdown must finish before the next test arms its timers; a stuck renderer call fails the test instead of
  // leaking this runtime into the next one. Shutdown errors from partial storage doubles are not the test's subject.
  onTestFinished(async () => {
    vi.useRealTimers();
    const result = await Promise.race([
      application.terminate(),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), shutdownLimitMs))
    ]);
    if (result === 'timeout') {
      throw new Error(`The test runtime did not shut down within ${shutdownLimitMs} ms.`);
    }
  });

  return {
    /** Every event posted so far, in order; `next` consumes from the front. */
    events: events.all,
    send: (command: PaintCommand) => application.send(command),
    next: events.next,
    /** Sends `init` with a placeholder canvas and resolves on `ready`. */
    async init(extra: Partial<Extract<PaintCommand, { type: 'init' }>> = {}) {
      application.send({ type: 'init', canvas: {} as OffscreenCanvas, size: { width: 256, height: 256 }, dpr: 1, ...extra });
      await events.next((event) => event.type === 'ready');
    }
  };
}

/**
 * Resolves once `condition` holds, yielding only to already-queued microtasks, never to timers. Use it where the test
 * must prove work happens without a scheduled frame (fake timers stay frozen); prefer `next` when an event marks the
 * point. Rejects with `describe()` after `limit` microtask turns so a stuck runtime fails with context, not a timeout.
 */
export async function untilMicrotasks(condition: () => boolean, describe: () => string, limit = 500) {
  for (let turn = 0; turn < limit; turn++) {
    if (condition()) {
      return;
    }

    await Promise.resolve();
  }

  throw new Error(`Condition not reached after ${limit} microtask turns: ${describe()}`);
}

/**
 * Ordered event log with consuming waits. `next(matches)` resolves with the first matching event, dropping it and every
 * earlier event, so consecutive waits observe the runtime in order. A wait that no event satisfies within two seconds
 * of real time rejects with the unconsumed events, even while the test uses fake timers.
 */
function createEventLog() {
  const all: PaintEvent[] = [];
  let consumed = 0;
  const waiters = new Set<() => void>();

  return {
    all,
    push(event: PaintEvent) {
      all.push(event);
      waiters.forEach((wake) => wake());
    },
    next<Match extends PaintEvent = PaintEvent>(matches: (event: PaintEvent) => boolean) {
      return new Promise<Match>((resolve, reject) => {
        const check = () => {
          const index = all.findIndex((event, position) => position >= consumed && matches(event));

          if (index < 0) {
            return;
          }

          consumed = index + 1;
          settle();
          resolve(all[index] as Match);
        };
        const timeout = realSetTimeout(() => {
          settle();
          reject(new Error(`No matching paint event. Unconsumed: ${JSON.stringify(all.slice(consumed))}`));
        }, 2000);
        const settle = () => {
          realClearTimeout(timeout);
          waiters.delete(check);
        };

        waiters.add(check);
        check();
      });
    }
  };
}

// Captured at import, before a test installs fake timers, so wait deadlines measure real time.
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;

/** How long teardown waits for `terminate` before failing the finished test. */
const shutdownLimitMs = 2000;
