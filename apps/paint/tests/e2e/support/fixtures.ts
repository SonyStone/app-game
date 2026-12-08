import { test as base, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import type { PaintDebugApi } from '../../../src/features/debug/paintDebug';
import type { ExecutionMode } from '../../../src/features/engine/openPaintTransport';

export { expect } from '@playwright/test';

/** Starts each Paint test with isolated browser storage and gathers diagnostics before the page closes. */
export const test = base.extend<{ paint: PaintFixture }>({
  paint: [
    async ({ browser, page, baseURL, viewport, deviceScaleFactor }, use, testInfo) => {
      const paint = observePaintPage(page);
      const isolatedContexts: BrowserContext[] = [];
      let observed = paint;

      try {
        await use({
          ...paint,
          async newIsolatedPage() {
            const context = await browser.newContext({ baseURL, viewport, deviceScaleFactor });
            isolatedContexts.push(context);
            observed = observePaintPage(await context.newPage());
            return observed;
          }
        });
      } finally {
        if (testInfo.status !== 'skipped' && (testInfo.status !== 'passed' || testInfo.expectedStatus !== 'passed')) {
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

/** Observes a page before navigation. Remove the page to dispose the listeners. */
export function observePaintPage(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
  page.on('console', (entry) => {
    if (entry.type() === 'error') {
      consoleErrors.push(entry.text());
    }
  });

  /** Waits for the dev bridge, then for the runtime and its default IndexedDB checkpoint. */
  const waitSettled = async (options?: Parameters<PaintDebugApi['waitSettled']>[0]) => {
    await page.waitForFunction(() => Boolean(window.__paintDebug), undefined, { timeout: 30_000 });
    return page.evaluate((settleOptions) => window.__paintDebug!.waitSettled(settleOptions), options);
  };

  return {
    page,
    pageErrors,
    consoleErrors,
    waitSettled,
    /** Opens the shipped LEGO editor with the selected execution mode and waits for its checkpoint. */
    async goto(mode: ExecutionMode = 'worker') {
      await page.goto(mode === 'worker' ? '/' : '/?paintThread=main');
      return waitSettled();
    }
  };
}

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
