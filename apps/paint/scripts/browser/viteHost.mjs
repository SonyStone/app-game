import { chromium } from '@playwright/test';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer, preview } from 'vite';

const [cacheDir, mode, channel, warm = 'paint'] = process.argv.slice(2);
const entries = ['index.html', 'tests/browser/harness.html', 'variants.html', 'tests/browser/component-canvas.html'].filter(entry => existsSync(join(process.cwd(), entry)));
const stopped = once(process, 'disconnect');
const loopback = { host: '127.0.0.1', port: 0, strictPort: false };
let server;
try {
  if (mode === 'preview') {
    server = await preview({ cacheDir, preview: loopback });
  } else {
    server = await createServer({
      cacheDir, logLevel: 'warn',
      ...(entries.length ? { optimizeDeps: { entries } } : {}),
      server: { ...loopback, hmr: false, watch: null }
    });
    await server.listen();
    await server.environments.client.depsOptimizer?.scanProcessing;
  }

  const url = server.resolvedUrls.local[0].replace(/\/$/, '');
  if (mode !== 'preview' && warm === 'paint') {
    await warmPages(url);
  }
  if (process.connected) {
    process.send(url);
    await stopped;
  }
} finally {
  await server?.close();
  await rm(cacheDir, { recursive: true, force: true, maxRetries: 3 });
}

/** A cold dependency optimization can invalidate the first page's module URLs. Retry with a fresh page. */
async function warmPages(url) {
  const browser = await chromium.launch({
    channel: channel || undefined,
    args: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
  });
  try {
    for (const [path, api] of [['/', '__paintDebug'], ['/tests/browser/harness.html', 'paintVerifications']]) {
      for (let attempt = 1; ; attempt++) {
        const page = await browser.newPage();
        try {
          await page.goto(url + path, { waitUntil: 'domcontentloaded', timeout: 12_000 });
          await page.waitForFunction(key => Boolean(window[key]), api, { timeout: 8_000 });
          break;
        } catch (error) {
          if (attempt === 3) {
            throw new Error(`Could not initialize ${path} at ${url}`, { cause: error });
          }
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
}
