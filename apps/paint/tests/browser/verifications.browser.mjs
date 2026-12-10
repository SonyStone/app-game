import { chromium } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startBrowserServer } from '../../scripts/browser/server.mjs';
import { readAdobeBrushFixture } from '../../../../scripts/adobe-brush-fixture.mjs';

/**
 * Runs every real-GPU verification exported by `harness.ts` in headless Chromium with WebGPU.
 *
 *   node tests/browser/verifications.browser.mjs [name ...]
 *
 * Starts its own Vite dev server unless `PAINT_URL` points at a running one. The worker check runs in both isolation
 * modes, with a second Vite server for the other mode. Each verification runs in a fresh page;
 * it fails when it throws, when the page reports an uncaught error or a console error, or after
 * `PAINT_VERIFY_TIMEOUT_MS` (default 5 minutes). `PAINT_BROWSER_CHANNEL` selects an installed Chrome instead of
 * Playwright's Chromium. Per-verification logs and a JSON report are written outside the repository (`PAINT_OUTPUT`,
 * default `$TMPDIR/paint-verifications`). Exits non-zero when any verification fails.
 */
const timeout = Number(process.env.PAINT_VERIFY_TIMEOUT_MS ?? 5 * 60 * 1000);
const output = process.env.PAINT_OUTPUT ?? path.join(os.tmpdir(), 'paint-verifications');
const requested = process.argv.slice(2).filter((argument) => argument !== '--');
const channel = process.env.PAINT_BROWSER_CHANNEL || '';

await fs.mkdir(output, { recursive: true });
const server = process.env.PAINT_URL ? undefined : await startBrowserServer({ channel, crossOriginIsolated: false });
const baseURL = process.env.PAINT_URL ?? server.url;
const results = [];
let browser;
try {
  browser = await chromium.launch({
    channel: channel || undefined,
    headless: true,
    args: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
  });
  const available = await withPage(async (page) => {
    await page.goto(`${baseURL}/tests/browser/harness.html`);
    await page.waitForFunction(() => window.paintVerifications);
    return page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();

      if (!adapter) {
        throw new Error('GPU verifications require a WebGPU adapter.');
      }

      return {
        names: Object.keys(window.paintVerifications),
        isolated: crossOriginIsolated,
        adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture, description: adapter.info.description }
      };
    });
  });
  if (!available.ok) {
    throw new Error(`Harness failed to load: ${[available.error, ...available.pageErrors].filter(Boolean).join('\n')}`);
  }

  const unknown = requested.filter((name) => !available.value.names.includes(name));

  if (unknown.length) {
    throw new Error(`Unknown verifications: ${unknown.join(', ')}. Available: ${available.value.names.join(', ')}`);
  }

  console.log(`WebGPU adapter: ${JSON.stringify(available.value.adapter)}`);

  const names = requested.length ? requested : available.value.names;
  const primaryIsolation = server ? false : available.value.isolated;
  for (const name of names) {
    await runVerification(name, baseURL, name, name === 'worker' ? primaryIsolation : undefined);
  }

  if (names.includes('worker')) {
    const isolated = !primaryIsolation;
    const otherServer = await startBrowserServer({ channel, crossOriginIsolated: isolated });
    try {
      await runVerification('worker', otherServer.url, isolated ? 'worker-isolated' : 'worker-unisolated', isolated);
    } finally {
      await otherServer.close();
    }
  }
} finally {
  try {
    await browser?.close();
  } finally {
    await server?.close();
  }
}

await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(results, null, 2));
const failed = results.filter((result) => !result.ok);
console.log(`${results.length - failed.length}/${results.length} verifications passed. Logs: ${output}`);
process.exitCode = failed.length ? 1 : 0;

/** Runs and records one verification. The worker receives the expected isolation mode for its page. */
async function runVerification(name, url, label, expectedIsolation) {
  const started = performance.now();
  const result = await withPage(async (page) => {
    await page.goto(`${url}/tests/browser/harness.html`);
    await page.waitForFunction(() => window.paintVerifications);
    return page.evaluate(async ({ name, expectedIsolation }) => {
      const log = [];
      const report = message => log.push(String(message));
      if (name === 'worker') {
        await window.paintVerifications.worker(report, expectedIsolation);
      } else {
        await window.paintVerifications[name](report);
      }
      return log;
    }, { name, expectedIsolation });
  });
  const entry = {
    name: label,
    ok: result.ok,
    seconds: Math.round(performance.now() - started) / 1000,
    error: result.error,
    pageErrors: result.pageErrors,
    log: result.value ?? []
  };
  results.push(entry);
  await fs.writeFile(path.join(output, `${label}.log`), [...entry.log, ...(entry.error ? [`FAIL: ${entry.error}`] : [])].join('\n'));
  console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${label} (${entry.seconds}s)${entry.ok ? '' : `\n  ${[entry.error, ...entry.pageErrors].filter(Boolean).join('\n  ')}`}`);
}

/**
 * Runs `action` in a fresh page with the pinned Adobe fixture served at `/__fixtures/`. Resolves with the action's value
 * and any uncaught page errors or console errors; the run is not `ok` if either occurred, it threw, or it timed out.
 */
async function withPage(action) {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.stack ?? error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      pageErrors.push(`console.error: ${message.text()}`);
    }
  });
  page.on('crash', () => pageErrors.push('page crashed'));
  await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }));
  await page.route('**/__fixtures/*.abr', async (route) =>
    route.fulfill({
      contentType: 'application/octet-stream',
      body: await readAdobeBrushFixture(path.basename(new URL(route.request().url()).pathname))
    })
  );

  let timer;
  try {
    const value = await Promise.race([
      action(page),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${timeout} ms`)), timeout);
      })
    ]);
    return { ok: pageErrors.length === 0, value, pageErrors };
  } catch (error) {
    return { ok: false, error: error.stack ?? String(error), pageErrors };
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}
