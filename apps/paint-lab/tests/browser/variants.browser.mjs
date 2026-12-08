/* global window, document, console, getComputedStyle */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

/**
 * Chrome/WebGPU regression for the lab variants' layer panels (`desktop`, `zen`, `procreate`, and optionally
 * pixel comparison against a baseline checkout including `studio`).
 *
 *   node tests/browser/variants.browser.mjs
 *
 * Starts Vite on a free port unless `PAINT_LAB_URL` (or `PAINT_URL`) points at a running server.
 * `PAINT_PANELS_MASTER_URL` or `PAINT_MASTER_URL` optionally compares variant panels against a baseline checkout.
 * `PAINT_SCREENSHOTS` defaults to `paint-lab-variants` in the system temp directory.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));
const output = process.env.PAINT_SCREENSHOTS ?? path.join(os.tmpdir(), 'paint-lab-variants');
const servers = [];
const caches = [];
let browser;

try {
  await mkdir(output, { recursive: true });
  const url = process.env.PAINT_LAB_URL ?? process.env.PAINT_URL ?? (await startServer(root));
  const masterUrl = process.env.PAINT_PANELS_MASTER_URL ?? process.env.PAINT_MASTER_URL;
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 2,
    hasTouch: true
  });
  await context.addInitScript(() => {
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({ data }) => {
          if (data?.type === 'state') {
            window.paintState = data;
          }
        });
      }
    };
  });

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  try {
    await verifyOtherVariants(page, url, output);
    if (masterUrl) {
      await compareVariantPanels(browser, url, masterUrl, output);
    }

    assert.deepEqual(errors, [], 'lab variant checks have no uncaught errors');
  } finally {
    await context.close();
  }

  console.log(`Screenshots: ${output}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await Promise.all(servers.map((server) => server.close()));
  await Promise.all(caches.map((cache) => rm(cache, { recursive: true, force: true })));
}

/** Existing lab variants retain their layer selection, visibility and blend controls. */
async function verifyOtherVariants(page, url, output) {
  for (const id of ['desktop', 'zen', 'procreate']) {
    await page.goto(`${url}/variants.html#${id}`);
    await page.waitForFunction(() => window.paintState?.document.layers.length, undefined, { timeout: 60000 });
    if (id === 'zen') {
      await page
        .getByRole('button', { name: 'Tools · drag to move · hold, then drag for size and opacity', exact: true })
        .click();
      await page.getByRole('button', { name: 'Layers and export', exact: true }).click();
    }

    if (id === 'procreate') {
      await page.getByRole('button', { name: 'Layers', exact: true }).click();
    }

    const initial = await page.evaluate(() => window.paintState.document.layers.length);
    await page
      .getByRole('button', { name: id === 'desktop' || id === 'zen' ? 'New layer' : 'Add layer', exact: true })
      .click();
    await page.waitForFunction((n) => window.paintState.document.layers.length === n + 1, initial);
    const name = await page.evaluate(
      () => window.paintState.document.layers.find((l) => l.id === window.paintState.document.activeId).name
    );
    const eye = page.getByRole('checkbox', { name: `Show ${name}`, exact: true });
    await eye.click();
    await page.waitForFunction(
      () =>
        window.paintState.document.layers.find((l) => l.id === window.paintState.document.activeId).visible === false
    );

    if (id === 'desktop') {
      await page.getByRole('combobox', { name: 'Blend mode', exact: true }).selectOption('multiply');
    }

    if (id === 'procreate') {
      await page.getByRole('button', { name: 'Blend mode and opacity: Normal, 100 %', exact: true }).first().click();
      await page.getByRole('radio', { name: 'Multiply', exact: true }).click();
    }

    await page.waitForTimeout(200);
    await page.screenshot({ path: `${output}/layers-${id}.png` });
    console.log('PASS variant layer panel', id);
  }
}

/** Compares isolated, identically seeded layer panels against a baseline checkout. */
async function compareVariantPanels(browser, url, masterUrl, output) {
  for (const id of ['desktop', 'zen', 'procreate', 'studio']) {
    const shots = [];
    for (const [label, origin] of [
      ['current', url],
      ['master', masterUrl]
    ]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      try {
        const page = await context.newPage();
        await page.goto(`${origin}/variants.html#${id}`);
        await page
          .getByRole('button', {
            name:
              id === 'desktop'
                ? 'New layer'
                : id === 'zen'
                  ? 'Tools · drag to move · hold, then drag for size and opacity'
                  : 'Layers',
            exact: true
          })
          .waitFor({ timeout: 60000 });
        let panel;
        if (id === 'desktop') {
          panel = page.getByRole('listbox', { name: 'Layers', exact: true }).locator('..');
        } else if (id === 'zen') {
          await page
            .getByRole('button', { name: 'Tools · drag to move · hold, then drag for size and opacity', exact: true })
            .click();
          await page.getByRole('button', { name: 'Layers and export', exact: true }).click();
          panel = page.getByRole('dialog');
        } else {
          await page.getByRole('button', { name: 'Layers', exact: true }).click();
          panel =
            id === 'studio' ? page.locator('.paint-layers') : page.getByRole('dialog', { name: 'Layers', exact: true });
        }

        const add = page.getByRole('button', {
          name: ['desktop', 'zen'].includes(id) ? 'New layer' : 'Add layer',
          exact: true
        });
        await add.waitFor();
        await page.waitForFunction(
          (label) => !document.querySelector(`[aria-label="${label}"]`)?.disabled,
          ['desktop', 'zen'].includes(id) ? 'New layer' : 'Add layer'
        );
        await add.click();
        await page
          .getByRole(id === 'studio' ? 'button' : 'checkbox', {
            name: id === 'studio' ? 'Hide Layer 2' : 'Show Layer 2',
            exact: true
          })
          .waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(350);
        await page.mouse.move(1400, 900);
        shots.push(await panel.screenshot({ path: `${output}/compare-${id}-${label}.png`, animations: 'disabled' }));
        if (id === 'studio') {
          await page.getByRole('button', { name: 'Layer blend mode', exact: true }).click();
          const menu = page.getByRole('listbox', { name: 'Layer blend modes' });
          await menu.waitFor();
          assert.equal(await menu.evaluate((element) => getComputedStyle(element).width), '220px');
          await menu.screenshot({ path: `${output}/compare-studio-blend-${label}.png` });
        }
      } finally {
        await context.close();
      }
    }

    assert.ok(shots[0].equals(shots[1]), `${id} layer panel must be pixel-identical to master`);
    console.log('PASS pixel-identical layer panel vs master', id);
  }
}

/** Serves the lab checkout without watching or writing a Vite cache into it. */
async function startServer(appRoot) {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'paint-lab-vite-'));
  caches.push(cacheDir);
  const socket = createNetServer();
  await new Promise((resolve) => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const server = await createServer({
    root: appRoot,
    configFile: path.join(appRoot, 'vite.config.ts'),
    cacheDir,
    optimizeDeps: { entries: [path.join(appRoot, 'variants.html')] },
    logLevel: 'error',
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null }
  });
  servers.push(server);
  await server.listen();
  await server.environments.client.depsOptimizer?.scanProcessing;
  return server.resolvedUrls.local[0].replace(/\/$/, '');
}
