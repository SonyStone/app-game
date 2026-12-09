import { createSignal, runWithOwner } from 'solid-js';
import { breadcrumbCapacity } from '../../../scripts/paint-devtools/limits.mjs';
import { paintBreadcrumbLimits, type PaintBreadcrumb } from './paintBreadcrumbSchema';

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

  batch.push({ seq: ++sequence, t: performance.now(), ...event, detail: event.detail?.slice(0, paintBreadcrumbLimits.detail) });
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

/**
 * Whether frame notices should be produced: a registered connector with a DevTools client attached, or an external
 * binding, can read them. Reactive while a connector decides; false in production, which never reads it.
 */
export function paintFrameBreadcrumbsEnabled() {
  return frameBreadcrumbs()[0]() || typeof globalThis.__paintBreadcrumbSink === 'function';
}

/** Turns frame notices on or off for the connector; the external binding enables them regardless. */
export function syncPaintFrameBreadcrumbs(wanted: boolean) {
  frameBreadcrumbs()[1](wanted || typeof globalThis.__paintBreadcrumbSink === 'function');
}

type BreadcrumbBatch = (events: PaintBreadcrumb[]) => void;
let frameBreadcrumbSignal: ReturnType<typeof createSignal<boolean>> | undefined;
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

/**
 * Created on first dev use, so a production bundle that never reads it carries no reactive state from this module.
 * It belongs to no owner: the first reader is usually an effect, whose re-run would otherwise dispose it.
 */
function frameBreadcrumbs() {
  return (frameBreadcrumbSignal ??= runWithOwner(null, () => createSignal(false))!);
}
