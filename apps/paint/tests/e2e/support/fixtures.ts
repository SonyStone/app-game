import { expect, test as base, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import type { PaintDebugApi } from '../../../src/features/debug/paintDebug';
import type { PaintTraceError } from '../../../src/features/debug/paintTrace';
import type { ExecutionMode } from '../../../src/features/engine/openPaintTransport';
import { observeBlackbox, withPageDeadline, writePaintBlackbox } from './blackbox';

export { expect } from '@playwright/test';

/**
 * Starts each Paint test with isolated browser storage.
 * Console, worker, and breadcrumb events are buffered in Node during the test.
 * Exposing the sink enables frame diagnostics during E2E runs. Production leaves them off by default, so a spec that
 * should run the production frame path sets `test.use({ breadcrumbSink: false })`; it still gets Node-side console,
 * worker and failure diagnostics, only no breadcrumbs.
 * On failure, paint-blackbox.json is written without waiting out a wedged page, then the failure bundle.
 */
export const test = base.extend<{ paint: PaintFixture; breadcrumbSink: boolean }>({
  /** Whether pages expose `__paintBreadcrumbSink`, which turns on frame breadcrumbs; on unless a spec opts out. */
  breadcrumbSink: [true, { option: true }],
  paint: [
    async ({ browser, page, baseURL, viewport, deviceScaleFactor, breadcrumbSink }, use, testInfo) => {
      const paint = await observePaintPage(page, testInfo, undefined, { sink: breadcrumbSink });
      const isolatedContexts: BrowserContext[] = [];
      const observedPages = [paint];
      let failedErrorCheck = false;

      try {
        await use({
          ...paint,
          async newIsolatedPage() {
            const context = await browser.newContext({ baseURL, viewport, deviceScaleFactor });
            isolatedContexts.push(context);
            const isolated = await context.newPage();
            const observed = await observePaintPage(isolated, testInfo, undefined, { sink: breadcrumbSink });
            observedPages.push(observed);
            return observed;
          }
        });

        if (testInfo.status === 'passed') {
          for (const candidate of observedPages) {
            try {
              const checked = await withPageDeadline(candidate.assertNoUnexpectedErrors().then(() => true), 3_000);
              expect(checked, 'Page did not respond to the teardown error check').toBe(true);
            } catch (error) {
              diagnosticPages.set(testInfo, candidate);
              failedErrorCheck = true;
              throw error;
            }
          }
        }
      } finally {
        if (failedErrorCheck || (testInfo.status !== 'skipped' && (testInfo.status !== 'passed' || testInfo.expectedStatus !== 'passed'))) {
          await attachFailureBundle(diagnosticPages.get(testInfo) ?? paint, testInfo).catch(() => {});
        }

        await Promise.allSettled(isolatedContexts.map((context) => withPageDeadline(context.close(), 2_000)));
      }
    },
    { auto: true }
  ]
});

type PaintFixture = PaintPage & {
  /** Opens another page in fresh storage and uses it for subsequent failure diagnostics. */
  newIsolatedPage(): Promise<PaintPage>;
};

/** One page's editor controls and the errors it has emitted since observation began. */
export type PaintPage = ReturnType<typeof createPaintPage>;

const diagnosticPages = new WeakMap<TestInfo, PaintPage>();

type ExpectedError = { code: 'lost' | 'validation' } | { message: string };

/** Installs the binding before navigation and selects this page for the test's failure bundle, even after close. */
export async function observePaintPage(
  page: Page,
  testInfo: TestInfo,
  onBreadcrumb?: Parameters<typeof observeBlackbox>[1],
  options?: Parameters<typeof observeBlackbox>[2]
) {
  const observed = createPaintPage(page);
  diagnosticPages.set(testInfo, observed);
  await observeBlackbox(page, onBreadcrumb, options);
  return observed;
}

/** Dev builds report reactivity regressions as warnings even when the final frame looks correct. */
const solidDiagnostic = /STRICT_READ_UNTRACKED|\[(?:IMMUTABLE_UPDATE_IN_STORE|EFFECT_WRITES_OWN_SOURCE|EFFECT_RELAY_TEAR)\]/;

function createPaintPage(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  let expectedErrors: ExpectedError[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
  page.on('console', (entry) => {
    const message = entry.text();
    if (entry.type() === 'error' || solidDiagnostic.test(message)) {
      consoleErrors.push(message);
    }
  });

  /** Waits for the dev bridge, then for the runtime and its default IndexedDB checkpoint. */
  const waitSettled = async (options?: Parameters<PaintDebugApi['waitSettled']>[0]) => {
    await expect.poll(() => page.evaluate(() => Boolean(window.__paintDebug)), {
      message: debugBridgeRequired, timeout: 30_000
    }).toBe(true);
    const state = await page.evaluate((settleOptions) => window.__paintDebug!.waitSettled(settleOptions), options);
    checkTraceErrors(state.recentErrors);
    return state;
  };

  return {
    page,
    pageErrors,
    consoleErrors,
    waitSettled,
    /** Allows only these specific errors from deliberate fault injection on this page. */
    expectErrors(errors: ExpectedError[]) {
      expectedErrors = errors;
    },
    /** Checks all captured errors before a navigation can replace the in-page trace. */
    async assertNoUnexpectedErrors() {
      const trace = await page.evaluate(() => window.__paintDebug?.getTrace());
      expect(pageErrors, 'Uncaught page errors').toEqual([]);
      expect(consoleErrors, 'Unexpected console errors').toEqual([]);
      if (page.url() !== 'about:blank') {
        expect(trace, debugBridgeRequired).toBeDefined();
        checkTraceErrors(trace!.errors);
      }
    },
    /** Opens the shipped LEGO editor with the selected execution mode and waits for its checkpoint. */
    async goto(mode: ExecutionMode = 'worker') {
      await page.goto(mode === 'worker' ? '/' : '/?paintThread=main');
      return waitSettled();
    }
  };

  function checkTraceErrors(errors: PaintTraceError[]) {
    expect(errors.filter((error) => !expectedErrors.some((allowed) =>
      'code' in allowed ? error.code === allowed.code : error.message === allowed.message
    )), 'Unexpected editor errors').toEqual([]);
  }
}

const debugBridgeRequired = 'Paint E2E requires window.__paintDebug. Set PAINT_URL to a Paint development server.';

/** Attaches Node diagnostics, a bounded in-page snapshot, and a screenshot if Chrome can capture it in time. */
export async function attachFailureBundle({ page, pageErrors, consoleErrors }: PaintPage, testInfo: TestInfo) {
  const blackbox = await writePaintBlackbox(page, testInfo).catch(() => undefined);
  const bundlePath = testInfo.outputPath('failure-bundle.json');
  const screenshotPath = testInfo.outputPath('failure-bundle.png');
  await Promise.allSettled([
    writeFile(
      bundlePath,
      JSON.stringify(
        {
          commands: [],
          events: [],
          gpuErrors: [],
          errors: [],
          state: null,
          layerTileHashes: null,
          documentHash: null,
          ...blackbox?.snapshot,
          pageErrors,
          consoleErrors,
          evaluateTimedOut: blackbox?.evaluateTimedOut === true
        },
        null,
        2
      )
    ).then(() => testInfo.attach('failure-bundle', { path: bundlePath, contentType: 'application/json' })),
    withPageDeadline(page.screenshot({ timeout: 3_000 }), 3_000).then(async (image) => {
      if (image) {
        await writeFile(screenshotPath, image);
        await testInfo.attach('failure-bundle screenshot', { path: screenshotPath, contentType: 'image/png' });
      }
    })
  ]);
}
