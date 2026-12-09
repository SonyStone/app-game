import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { PaintBreadcrumb } from '../../src/features/debug/paintBreadcrumbSchema';
import { paintBlackboxSoFar, writePaintBlackbox } from './support/blackbox';
import { attachFailureBundle, expect, test, type PaintPage } from './support/fixtures';

test('records console errors, page errors, failed requests, and worker messages', async ({ paint }, testInfo) => {
  const { page } = paint;
  await page.route('http://127.0.0.1:9/blackbox-missing', (route) => route.abort('failed'));
  await page.evaluate(() => {
    console.error('blackbox-console-error');
    setTimeout(() => {
      throw new Error('blackbox-page-error');
    }, 0);
    const source = 'console.error("blackbox-worker-error")';
    const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
    worker.addEventListener('error', () => {});
    return fetch('http://127.0.0.1:9/blackbox-missing').catch(() => undefined);
  });

  await expect.poll(() => {
    const soFar = paintBlackboxSoFar(page);
    return {
      console: soFar.console.some((entry) => entry.type === 'error' && entry.text.includes('blackbox-console-error')),
      pageError: soFar.pageErrors.some((entry) => entry.includes('blackbox-page-error')),
      failed: soFar.requestFailed.some((entry) => entry.url.includes('blackbox-missing') && entry.errorText.length > 0),
      worker: soFar.workers.some((entry) => entry.event === 'console' && entry.text?.includes('blackbox-worker-error'))
    };
  }).toEqual({ console: true, pageError: true, failed: true, worker: true });

  const bundle = await writePaintBlackbox(page, testInfo);
  expect(bundle.evaluateTimedOut).toBe(false);
  expect(bundle.console.some((entry) => entry.text.includes('blackbox-console-error'))).toBe(true);
  expect(bundle.pageErrors.some((entry) => entry.includes('blackbox-page-error'))).toBe(true);
  expect(bundle.requestFailed.some((entry) => entry.url.includes('blackbox-missing'))).toBe(true);
  expect(bundle.workers.some((entry) => entry.text?.includes('blackbox-worker-error'))).toBe(true);

  const saved = JSON.parse(await readFile(testInfo.outputPath('paint-blackbox.json'), 'utf8')) as {
    pageErrors: string[];
  };
  expect(saved.pageErrors.some((entry) => entry.includes('blackbox-page-error'))).toBe(true);
  expect(testInfo.attachments.some((attachment) => attachment.name === 'paint-blackbox')).toBe(true);
  // The auto fixture fails a passed test that still holds these errors. The bundle already has its own copies.
  releaseObservedErrors(paint);
});

test('records the editor request and reply for a document hash', async ({ paint }) => {
  await paint.goto();
  const lastSeq = paintBlackboxSoFar(paint.page).breadcrumbs.at(-1)?.seq ?? 0;
  await paint.page.evaluate(() => window.__paintDebug!.getDocumentHash());
  await expect.poll(() => {
    const { breadcrumbs, outstandingRequestIds } = paintBlackboxSoFar(paint.page);
    const request = breadcrumbs.find((event) => event.seq > lastSeq && event.kind === 'request' && event.detail === 'document-hash');
    return !!request?.requestId && breadcrumbs.some((event) =>
      event.kind === 'reply' && event.requestId === request.requestId && event.seq > request.seq
    ) && !outstandingRequestIds.includes(request.requestId);
  }).toBe(true);
});

test('records breadcrumbs sent through the page sink', async ({ paint }, testInfo) => {
  const { page } = paint;
  await paint.goto();
  await page.evaluate(async () => {
    const sink = globalThis.__paintBreadcrumbSink;
    if (!sink) {
      throw new Error('missing __paintBreadcrumbSink');
    }

    await sink({ seq: 1_000, t: 1_000, kind: 'request', requestId: 'blackbox-open', detail: 'open' });
    await sink({ seq: 1_001, t: 1_001, kind: 'receipt', requestId: 'blackbox-open', detail: 'receipt' });
    await sink({ seq: 1_002, t: 1_002, kind: 'request', requestId: 'blackbox-done', detail: 'done' });
    await sink({ seq: 1_003, t: 1_003, kind: 'reply', requestId: 'blackbox-done', detail: 'done' });

    for (let seq = 0; seq < 520; seq += 1) {
      const event: PaintBreadcrumb = {
        seq,
        t: seq,
        kind: 'frame',
        frame: seq,
        detail: seq === 0 ? 'blackbox-first' : seq === 519 ? 'blackbox-last' : 'blackbox-fill'
      };
      await sink(event);
    }
  });

  const bundle = await writePaintBlackbox(page, testInfo);
  expect(bundle.evaluateTimedOut).toBe(false);
  expect(bundle.snapshot?.state.ready).toBe(true);
  expect(bundle.breadcrumbs).toHaveLength(500);
  expect(bundle.breadcrumbs.some((event) => event.detail === 'blackbox-first')).toBe(false);
  expect(bundle.breadcrumbs.some((event) => event.detail === 'blackbox-last')).toBe(true);
  expect(bundle.outstandingRequestIds).toContain('blackbox-open');
  expect(bundle.outstandingRequestIds).not.toContain('blackbox-done');

  const saved = JSON.parse(await readFile(testInfo.outputPath('paint-blackbox.json'), 'utf8')) as {
    outstandingRequestIds: string[];
    breadcrumbs: { detail?: string }[];
  };
  expect(saved.breadcrumbs).toHaveLength(500);
  expect(saved.outstandingRequestIds).toContain('blackbox-open');
  expect(saved.outstandingRequestIds).not.toContain('blackbox-done');
});

test('writes a black box while the main thread is wedged', async ({ paint }, testInfo) => {
  const { page } = paint;
  await page.evaluate(async () => {
    const sink = globalThis.__paintBreadcrumbSink;
    if (!sink) {
      throw new Error('missing __paintBreadcrumbSink');
    }

    await sink({
      seq: 1,
      t: 1,
      kind: 'phase',
      phase: 'before-wedge',
      detail: 'blackbox-before-wedge'
    });
  });
  const wedge = wedgeRenderer(page);
  await wedge.started;

  const started = performance.now();
  const writing = attachFailureBundle(paint, testInfo);
  await expect.poll(async () => {
    const contents = await readFile(testInfo.outputPath('paint-blackbox.json'), 'utf8').catch(() => '');
    return contents.includes('blackbox-before-wedge') && contents.includes('"evaluateTimedOut": false');
  }, { timeout: 2_000 }).toBe(true);
  await writing;
  expect(performance.now() - started).toBeLessThan(10_000);

  const bundle = JSON.parse(await readFile(testInfo.outputPath('paint-blackbox.json'), 'utf8'));
  expect(bundle).toMatchObject({ evaluateTimedOut: true, snapshot: null });
  expect(bundle.breadcrumbs).toContainEqual(expect.objectContaining({ detail: 'blackbox-before-wedge' }));
  const failure = JSON.parse(await readFile(testInfo.outputPath('failure-bundle.json'), 'utf8'));
  expect(failure.evaluateTimedOut).toBe(true);
  await wedge.finished;
});

test('collects diagnostics after a test fails on a wedged renderer', async ({ paint }) => {
  await wedgeRenderer(paint.page).started;
  test.fail();
  throw new Error('Deliberate failure while the renderer is wedged');
});

/** Signals Node from inside the renderer task so the test starts timing after the wedge begins. */
function wedgeRenderer(page: Page) {
  const started = page.waitForEvent('console', (entry) => entry.text() === 'wedged');
  const finished = page.evaluate(() => {
    console.log('wedged');
    const end = performance.now() + 12_000;
    while (performance.now() < end) {
      // Keep evaluate and screenshot pending beyond the failure bundle deadline.
    }
  });
  void finished.catch(() => {});
  return { started, finished };
}

/** Drops errors from the end-of-test check. The black box keeps the copies it already wrote. */
function releaseObservedErrors(paint: PaintPage) {
  paint.pageErrors.length = 0;
  paint.consoleErrors.length = 0;
}
