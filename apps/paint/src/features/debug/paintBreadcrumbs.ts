import { breadcrumbCapacity } from '../../../scripts/paint-devtools/limits.mjs';

/** Lightweight editor activity shared with the DevTools bridge and Playwright. */
export type PaintBreadcrumb = {
  seq: number;
  t: number;
  kind: 'request' | 'reply' | 'receipt' | 'frame' | 'phase' | 'error';
  requestId?: string;
  opId?: number;
  generation?: number;
  phase?: string;
  frame?: number;
  detail?: string;
};

declare global {
  var __paintBreadcrumbSink: ((event: PaintBreadcrumb) => unknown) | undefined;
}

type BreadcrumbBatch = (events: PaintBreadcrumb[]) => void;
const listeners = new Set<BreadcrumbBatch>();
let history: PaintBreadcrumb[] = [];
let batch: PaintBreadcrumb[] = [];
let sequence = 0;
let scheduled = false;

/** Queues a bounded diagnostic batch outside the paint loop. */
export function emitPaintBreadcrumb(event: Omit<PaintBreadcrumb, 'seq' | 't'>) {
  if (batch.length === breadcrumbCapacity) {
    batch.shift();
  }

  batch.push({ seq: ++sequence, t: performance.now(), ...event, detail: event.detail?.slice(0, 512) });
  if (!scheduled) {
    scheduled = true;
    setTimeout(flush, 0);
  }
}

/** Subscribes to diagnostic batches until the returned disposer is called. */
export function observePaintBreadcrumbs(listener: BreadcrumbBatch) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Returns startup and recent activity for a connector that just registered. */
export function recentPaintBreadcrumbs() {
  return [...history];
}

function flush() {
  scheduled = false;
  const events = batch;
  batch = [];
  history = [...history, ...events].slice(-breadcrumbCapacity);

  for (const listener of listeners) {
    try {
      listener(events);
    } catch {
      // A socket may close while diagnostics are being relayed.
    }
  }

  const sink = globalThis.__paintBreadcrumbSink;
  if (typeof sink === 'function') {
    for (const event of events) {
      try {
        void Promise.resolve(sink(event)).catch(() => {});
      } catch {
        // A diagnostic consumer must never interrupt the editor.
      }
    }
  }
}
