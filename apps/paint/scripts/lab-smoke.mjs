/**
 * Builds Paint Lab, then opens the variants list and the component canvas in Chrome.
 * The server is the shared Vite host, with Paint's editor warm-up skipped.
 */
import { chromium, expect as playwrightExpect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { startBrowserServer } from './browser/server.mjs';

const expect = playwrightExpect.configure({ timeout: 30_000 });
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
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  page.on('console', message => {
    if (message.type() === 'error') {
      errors.push(`console.error: ${message.text()} at ${message.location().url}`);
    }
  });
  page.on('requestfailed', request => errors.push(`${request.method()} ${request.url()} ${request.failure()?.errorText}`));
  page.on('response', response => {
    if (response.status() >= 400) {
      errors.push(`HTTP ${response.status()} ${response.url()}`);
    }
  });

  try {
    await page.goto(`${server.url}/variants.html`, { timeout: 60_000 });
    await expect(page.getByRole('heading', { name: 'Paint variants' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Classic' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Feature demos' })).toBeVisible();

    await page.goto(`${server.url}/tests/browser/component-canvas.html`, { timeout: 60_000 });
    const canvas = page.getByRole('navigation', { name: 'Canvas' });
    await expect(canvas.getByRole('button', { name: 'Fit all' })).toBeVisible();
    await expect(canvas.getByRole('status')).toHaveText('Stars saved');
  } catch (error) {
    errors.push(error.stack ?? error.message);
  }

  if (errors.length) {
    throw new Error(errors.join('\n'));
  }
  console.log('Paint Lab built successfully. Chrome rendered the variants list and component canvas.');
} finally {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}
