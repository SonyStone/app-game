import { expect, test as base, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import type { PaintDebugApi } from '../../../src/features/debug/paintDebug';
import type { PaintTraceError } from '../../../src/features/debug/paintTrace';
import type { ExecutionMode } from '../../../src/features/engine/openPaintTransport';

export { expect } from '@playwright/test';

/** Starts each Paint test with isolated browser storage and gathers diagnostics before the page closes. */
export const test = base.extend<{ paint: PaintFixture }>({
  paint: [
    async ({ browser, page, baseURL, viewport, deviceScaleFactor }, use, testInfo) => {
      const paint = observePaintPage(page);
      const isolatedContexts: BrowserContext[] = [];
      const observedPages = [paint];
      let observed = paint;
      let failedErrorCheck = false;

      try {
        await use({
          ...paint,
          async newIsolatedPage() {
            const context = await browser.newContext({ baseURL, viewport, deviceScaleFactor });
            isolatedContexts.push(context);
            observed = observePaintPage(await context.newPage());
            observedPages.push(observed);
            return observed;
          }
        });

        if (testInfo.status === 'passed') {
          for (const candidate of observedPages) {
            try {
              await candidate.assertNoUnexpectedErrors();
            } catch (error) {
              observed = candidate;
              failedErrorCheck = true;
              throw error;
            }
          }
        }
      } finally {
        if (failedErrorCheck || (testInfo.status !== 'skipped' && (testInfo.status !== 'passed' || testInfo.expectedStatus !== 'passed'))) {
          await attachFailureBundle(observed, testInfo).catch(() => {});
        }

        await Promise.allSettled(isolatedContexts.map((context) => context.close()));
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
export type PaintPage = ReturnType<typeof observePaintPage>;

type ExpectedError = { code: 'lost' | 'validation' } | { message: string };

/** Observes a page before navigation. Remove the page to dispose the listeners. */
export function observePaintPage(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  let expectedErrors: ExpectedError[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
  page.on('console', (entry) => {
    if (entry.type() === 'error' || entry.text().includes('STRICT_READ_UNTRACKED')) {
      consoleErrors.push(entry.text());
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

async function attachFailureBundle({ page, pageErrors, consoleErrors }: PaintPage, testInfo: TestInfo) {
  const snapshot = await page
    .evaluate(async () => {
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
    })
    .catch(() => null);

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
          ...snapshot,
          pageErrors,
          consoleErrors
        },
        null,
        2
      )
    ).then(() => testInfo.attach('failure-bundle', { path: bundlePath, contentType: 'application/json' })),
    page
      .screenshot({ path: screenshotPath, timeout: 5_000 })
      .then(() => testInfo.attach('failure-bundle screenshot', { path: screenshotPath, contentType: 'image/png' }))
  ]);
}
