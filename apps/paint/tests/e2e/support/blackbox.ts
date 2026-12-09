import * as timers from 'node:timers';
import { writeFile } from 'node:fs/promises';
import type { Page, TestInfo } from '@playwright/test';
import type { PaintDebugApi, PaintDebugState } from '../../../src/features/debug/paintDebug';
import type { PaintTrace } from '../../../src/features/debug/paintTrace';
import type { PaintBreadcrumb } from '../../../src/features/debug/paintBreadcrumbs';

export type { PaintBreadcrumb } from '../../../src/features/debug/paintBreadcrumbs';

/**
 * Buffers console, page, worker, crash, request, and breadcrumb events for `page`.
 * Install this before navigation. The returned promise resolves once `__paintBreadcrumbSink` is exposed.
 * The first call may also subscribe to each delivered breadcrumb. Later calls reuse the binding.
 */
export function observeBlackbox(page: Page, onBreadcrumb?: (event: PaintBreadcrumb) => void) {
  const existing = sessions.get(page);
  if (existing) {
    return existing.ready;
  }

  const session = startBlackbox(page, onBreadcrumb);
  sessions.set(page, session);
  return session.ready;
}

/** A copy of the buffers collected so far. Does not call into the page. */
export function paintBlackboxSoFar(page: Page) {
  const session = sessionFor(page);
  return {
    url: page.url(),
    console: session.console.slice(),
    pageErrors: session.pageErrors.slice(),
    crashes: session.crashes.slice(),
    workers: session.workers.slice(),
    requestFailed: session.requestFailed.slice(),
    breadcrumbs: session.breadcrumbs.slice(),
    outstandingRequestIds: [...session.openRequests]
  };
}

/**
 * Saves the Node buffers before contacting the page, then updates and attaches the bundle.
 * A wedged renderer gets three seconds to return its trace and hashes.
 */
export async function writePaintBlackbox(page: Page, testInfo: TestInfo): Promise<PaintBlackbox> {
  const bundle: PaintBlackbox = { ...paintBlackboxSoFar(page), evaluateTimedOut: false, snapshot: null };
  const bundlePath = testInfo.outputPath('paint-blackbox.json');
  await writeFile(bundlePath, JSON.stringify(bundle, null, 2));

  const snapshot = await withPageDeadline(page.evaluate(readPageDiagnostics).catch(() => null), 3_000);
  Object.assign(bundle, paintBlackboxSoFar(page), { evaluateTimedOut: snapshot === undefined, snapshot: snapshot ?? null });
  await writeFile(bundlePath, JSON.stringify(bundle, null, 2));
  await testInfo.attach('paint-blackbox', { path: bundlePath, contentType: 'application/json' });
  return bundle;
}

/** Returns undefined when a page call outlives its Node timer. A late rejection is consumed by the race. */
export async function withPageDeadline<T>(operation: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof timers.setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<undefined>((resolve) => {
        timer = timers.setTimeout(() => resolve(undefined), ms);
      })
    ]);
  } finally {
    timers.clearTimeout(timer);
  }
}

/** In-page trace and hashes. Null when the debug bridge is absent. */
export type PaintFailureSnapshot = {
  commands: PaintTrace['commands'];
  events: PaintTrace['events'];
  gpuErrors: PaintTrace['gpuErrors'];
  errors: PaintTrace['errors'];
  state: PaintDebugState;
  layerTileHashes: Awaited<ReturnType<PaintDebugApi['getLayerTileHashes']>> | null;
  documentHash: Awaited<ReturnType<PaintDebugApi['getDocumentHash']>> | null;
};

/** Diagnostics held in the Node process, plus the optional in-page snapshot. */
export type PaintBlackbox = {
  url: string;
  console: ConsoleEntry[];
  pageErrors: string[];
  crashes: CrashEntry[];
  workers: WorkerEntry[];
  requestFailed: FailedRequest[];
  breadcrumbs: PaintBreadcrumb[];
  /** `request` ids that never received a `reply`. Receipts do not close a request. */
  outstandingRequestIds: string[];
  /** True when the in-page snapshot did not return within three seconds. */
  evaluateTimedOut: boolean;
  snapshot: PaintFailureSnapshot | null;
};

type ConsoleEntry = { type: string; text: string };
type CrashEntry = { url: string };
type WorkerEntry = { url: string; event: 'open' | 'console' | 'close'; type?: string; text?: string };
type FailedRequest = { url: string; method: string; errorText: string };

type BlackboxSession = ReturnType<typeof startBlackbox>;

const sessions = new WeakMap<Page, BlackboxSession>();
const breadcrumbLimit = 500;

const bufferLimits = {
  console: 300,
  pageErrors: 100,
  crashes: 20,
  workers: 200,
  requestFailed: 100
};

const breadcrumbKinds = new Set(['request', 'reply', 'receipt', 'frame', 'phase', 'error']);

function sessionFor(page: Page) {
  const session = sessions.get(page);
  if (!session) {
    throw new Error('writePaintBlackbox requires observeBlackbox on this page before navigation.');
  }

  return session;
}

function startBlackbox(page: Page, onBreadcrumb?: (event: PaintBreadcrumb) => void) {
  const consoleMessages: ConsoleEntry[] = [];
  const pageErrors: string[] = [];
  const crashes: CrashEntry[] = [];
  const workers: WorkerEntry[] = [];
  const requestFailed: FailedRequest[] = [];
  const breadcrumbs: PaintBreadcrumb[] = [];
  const openRequests = new Set<string>();

  page.on('console', (entry) => {
    remember(consoleMessages, { type: entry.type(), text: entry.text() }, bufferLimits.console);
  });
  page.on('pageerror', (error) => {
    remember(pageErrors, error.stack ?? error.message, bufferLimits.pageErrors);
  });
  page.on('crash', () => {
    remember(crashes, { url: page.url() }, bufferLimits.crashes);
  });
  page.on('worker', (worker) => {
    remember(workers, { url: worker.url(), event: 'open' }, bufferLimits.workers);
    worker.on('console', (entry) => {
      remember(workers, { url: worker.url(), event: 'console', type: entry.type(), text: entry.text() }, bufferLimits.workers);
    });
    worker.on('close', () => {
      remember(workers, { url: worker.url(), event: 'close' }, bufferLimits.workers);
    });
  });
  page.on('requestfailed', (request) => {
    remember(requestFailed, {
      url: request.url(),
      method: request.method(),
      errorText: request.failure()?.errorText ?? ''
    }, bufferLimits.requestFailed);
  });

  const ready = page.exposeBinding('__paintBreadcrumbSink', (_source, event: unknown) => {
    const breadcrumb = normalizeBreadcrumb(event);
    if (breadcrumb) {
      if (breadcrumb.requestId && breadcrumb.kind === 'request') {
        openRequests.add(breadcrumb.requestId);
      } else if (breadcrumb.requestId && breadcrumb.kind === 'reply') {
        openRequests.delete(breadcrumb.requestId);
      }

      remember(breadcrumbs, breadcrumb, breadcrumbLimit);
      onBreadcrumb?.(breadcrumb);
    }
  }).then(() => undefined);

  return { ready, console: consoleMessages, pageErrors, crashes, workers, requestFailed, breadcrumbs, openRequests };
}

function normalizeBreadcrumb(value: unknown): PaintBreadcrumb | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const event = value as Record<string, unknown>;
  if (typeof event.seq !== 'number' || typeof event.t !== 'number' || typeof event.kind !== 'string') {
    return undefined;
  }

  if (!breadcrumbKinds.has(event.kind)) {
    return undefined;
  }

  return {
    seq: event.seq,
    t: event.t,
    kind: event.kind as PaintBreadcrumb['kind'],
    ...(typeof event.requestId === 'string' ? { requestId: event.requestId.slice(0, 200) } : {}),
    ...(typeof event.opId === 'number' ? { opId: event.opId } : {}),
    ...(typeof event.generation === 'number' ? { generation: event.generation } : {}),
    ...(typeof event.phase === 'string' ? { phase: event.phase.slice(0, 200) } : {}),
    ...(typeof event.frame === 'number' ? { frame: event.frame } : {}),
    ...(typeof event.detail === 'string' ? { detail: event.detail.slice(0, 512) } : {})
  };
}

/** Reads the debug bridge. Hash reads give up after 2 seconds so a slow GPU does not eat the outer limit. */
async function readPageDiagnostics(): Promise<PaintFailureSnapshot | null> {
  const debug = window.__paintDebug;
  if (!debug) {
    return null;
  }

  const { commands, events, gpuErrors, errors } = debug.getTrace();
  const state = debug.getState();
  const deadline = new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000));
  const [layerTileHashes, documentHash] = await Promise.all([
    Promise.race([debug.getLayerTileHashes().catch(() => null), deadline]),
    Promise.race([debug.getDocumentHash().catch(() => null), deadline])
  ]);
  return { commands, events, gpuErrors, errors, state, layerTileHashes, documentHash };
}

function remember<T>(items: T[], item: T, limit: number) {
  items.push(item);
  if (items.length > limit) {
    items.splice(0, items.length - limit);
  }
}
