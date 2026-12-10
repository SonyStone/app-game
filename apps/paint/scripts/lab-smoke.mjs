/**
 * Builds Paint Lab, then opens the variants list and the component canvas in Chrome.
 * The server is the shared Vite host, with Paint's editor warm-up skipped.
 */
import { chromium, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { startBrowserServer } from './browser/server.mjs';

const lab = fileURLToPath(new URL('../../paint-lab/', import.meta.url));
const build = spawn('pnpm', ['build'], { cwd: lab, stdio: 'inherit' });
const [buildCode] = await Promise.race([
  once(build, 'exit'),
  once(build, 'error').then(([error]) => {
    throw error;
  })
]);
if (buildCode !== 0) {
  throw new Error(`Paint Lab build exited ${buildCode ?? 1}.`);
}

const server = await startBrowserServer({
  cwd: lab,
  warm: false,
  channel: process.env.PAINT_BROWSER_CHANNEL || 'chrome'
});
let browser;
try {
  browser = await chromium.launch({
    channel: process.env.PAINT_BROWSER_CHANNEL || 'chrome',
    headless: true,
    args: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${server.url}/variants.html`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await expect(page.getByRole('heading', { name: 'Paint variants' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Classic' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Feature demos' })).toBeVisible();
  const exported = await page.evaluate(async () => {
    const canvas = await import('/src/component-canvas/ComponentCanvas.tsx');
    return typeof canvas.ComponentCanvas;
  });
  if (exported !== 'function') {
    throw new Error(`Component canvas export is ${exported}.`);
  }
  if (errors.length) {
    throw new Error(errors.join('\n'));
  }
  console.log('Lab smoke opened the variants list and loaded the component canvas.');
} finally {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}
