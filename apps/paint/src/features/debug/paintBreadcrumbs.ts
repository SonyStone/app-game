import { createSignal } from 'solid-js';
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

/**
 * Sends requests, replies and errors before returning. Other events batch on a timer
 * and can be lost if the page hangs before it runs. A crash or transport
 * failure can still prevent delivery of a batch handed to the socket or sink.
 */
export function emitPaintBreadcrumb(event: Omit<PaintBreadcrumb, 'seq' | 't'>) {
  if (batch.length === breadcrumbCapacity) {
    batch.shift();
  }

  batch.push({ seq: ++sequence, t: performance.now(), ...event, detail: event.detail?.slice(0, 512) });
  if (event.kind === 'error' || event.kind === 'request' || event.kind === 'reply') {
    flush();
  } else {
    pendingFlush ??= setTimeout(flush, 0);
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

/** Enables frame notices only while a registered connector or external binding can read them. */
export function paintFrameBreadcrumbsEnabled() {
  return frameBreadcrumbsEnabled() || typeof globalThis.__paintBreadcrumbSink === 'function';
}

/** Refreshes the observable frame subscription when either diagnostic consumer changes. */
export function syncPaintFrameBreadcrumbs(registered: boolean) {
  setFrameBreadcrumbsEnabled(registered || typeof globalThis.__paintBreadcrumbSink === 'function');
}

type BreadcrumbBatch = (events: PaintBreadcrumb[]) => void;
const [frameBreadcrumbsEnabled, setFrameBreadcrumbsEnabled] = createSignal(false);
const listeners = new Set<BreadcrumbBatch>();
let history: PaintBreadcrumb[] = [];
let batch: PaintBreadcrumb[] = [];
let sequence = 0;
let pendingFlush: ReturnType<typeof setTimeout> | undefined;

function flush() {
  clearTimeout(pendingFlush);
  pendingFlush = undefined;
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
