import { writeFile } from 'node:fs/promises';
import type { Page, TestInfo } from '@playwright/test';
import type { PaintDebugApi, PaintDebugState } from '../../../src/features/debug/paintDebug';
import type { PaintTrace } from '../../../src/features/debug/paintTrace';

/** How long a wedged page may stall the in-page snapshot before the bundle is written anyway. */
const evaluateLimitMs = 3_000;

/** Breadcrumbs kept per page. The editor coalesces frames before they reach this sink. */
const breadcrumbLimit = 500;

const bufferLimits = {
  console: 300,
  pageErrors: 100,
  crashes: 20,
  workers: 200,
  requestFailed: 100
};

const breadcrumbKinds = new Set(['request', 'reply', 'receipt', 'frame', 'phase', 'error']);

/** One editor breadcrumb, matching the page sink payload. */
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

type ConsoleEntry = { type: string; text: string };
type CrashEntry = { url: string };
type WorkerEntry = { url: string; event: 'open' | 'console' | 'close'; type?: string; text?: string };
type FailedRequest = { url: string; method: string; errorText: string };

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
  /** True when the in-page snapshot did not return within {@link evaluateLimitMs}. */
  evaluateTimedOut: boolean;
  snapshot: PaintFailureSnapshot | null;
};

type BlackboxSession = {
  ready: Promise<void>;
  console: ConsoleEntry[];
  pageErrors: string[];
  crashes: CrashEntry[];
  workers: WorkerEntry[];
  requestFailed: FailedRequest[];
  breadcrumbs: PaintBreadcrumb[];
};

const sessions = new WeakMap<Page, BlackboxSession>();

/**
 * Writes `paint-blackbox.json` and attaches it.
 * The in-page snapshot is limited to 3 seconds, so a wedged main thread still produces a file.
 * `evaluateTimedOut` is true when that snapshot does not return in time.
 */
export async function writePaintBlackbox(page: Page, testInfo: TestInfo): Promise<PaintBlackbox> {
  const session = sessionFor(page);
  const evaluated = await readSnapshot(page);
  const breadcrumbs = session.breadcrumbs.slice();
  const bundle: PaintBlackbox = {
    url: page.url(),
    console: session.console.slice(),
    pageErrors: session.pageErrors.slice(),
    crashes: session.crashes.slice(),
    workers: session.workers.slice(),
    requestFailed: session.requestFailed.slice(),
    breadcrumbs,
    outstandingRequestIds: outstandingRequestIds(breadcrumbs),
    evaluateTimedOut: evaluated.evaluateTimedOut,
    snapshot: evaluated.snapshot
  };
  const bundlePath = testInfo.outputPath('paint-blackbox.json');
  await writeFile(bundlePath, JSON.stringify(bundle, null, 2));
  await testInfo.attach('paint-blackbox', { path: bundlePath, contentType: 'application/json' });
  return bundle;
}

/**
 * Buffers console, page, worker, crash, request, and breadcrumb events for `page`.
 * Install this before navigation. The returned promise resolves once `__paintBreadcrumbSink` is exposed.
 * Safe to call again on the same page.
 */
export function observeBlackbox(page: Page) {
  const existing = sessions.get(page);
  if (existing) {
    return existing.ready;
  }

  const session = startBlackbox(page);
  sessions.set(page, session);
  return session.ready;
}

/** A copy of the buffers collected so far. Does not call into the page. */
export function paintBlackboxSoFar(page: Page) {
  const session = sessionFor(page);
  const breadcrumbs = session.breadcrumbs.slice();
  return {
    url: page.url(),
    console: session.console.slice(),
    pageErrors: session.pageErrors.slice(),
    crashes: session.crashes.slice(),
    workers: session.workers.slice(),
    requestFailed: session.requestFailed.slice(),
    breadcrumbs,
    outstandingRequestIds: outstandingRequestIds(breadcrumbs)
  };
}

function sessionFor(page: Page) {
  const session = sessions.get(page);
  if (!session) {
    throw new Error('writePaintBlackbox requires observeBlackbox on this page before navigation.');
  }

  return session;
}

function startBlackbox(page: Page): BlackboxSession {
  const consoleMessages: ConsoleEntry[] = [];
  const pageErrors: string[] = [];
  const crashes: CrashEntry[] = [];
  const workers: WorkerEntry[] = [];
  const requestFailed: FailedRequest[] = [];
  const breadcrumbs: PaintBreadcrumb[] = [];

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
      remember(breadcrumbs, breadcrumb, breadcrumbLimit);
    }
  }).then(() => undefined);

  return { ready, console: consoleMessages, pageErrors, crashes, workers, requestFailed, breadcrumbs };
}

/** Request ids with no later reply. A receipt leaves the request outstanding. */
function outstandingRequestIds(breadcrumbs: readonly PaintBreadcrumb[]) {
  const open: string[] = [];
  for (const event of breadcrumbs) {
    const requestId = event.requestId;
    if (!requestId) {
      continue;
    }

    if (event.kind === 'request') {
      if (!open.includes(requestId)) {
        open.push(requestId);
      }
      continue;
    }

    if (event.kind === 'reply') {
      const index = open.indexOf(requestId);
      if (index !== -1) {
        open.splice(index, 1);
      }
    }
  }

  return open;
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

async function readSnapshot(page: Page) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = page.evaluate(readPageDiagnostics).then(
    (snapshot) => ({ snapshot, evaluateTimedOut: false as const }),
    () => ({ snapshot: null, evaluateTimedOut: false as const })
  );
  const timeout = new Promise<{ snapshot: null; evaluateTimedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ snapshot: null, evaluateTimedOut: true }), evaluateLimitMs);
  });
  const result = await Promise.race([pending, timeout]);
  if (timer) {
    clearTimeout(timer);
  }

  return result;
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
