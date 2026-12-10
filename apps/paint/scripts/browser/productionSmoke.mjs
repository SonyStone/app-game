import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { startBrowserServer } from './server.mjs';

const server = await startBrowserServer({ preview: true });
let browser;
try {
  browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.url);
  await page.locator('[data-part-kind="action:options"] button').first().click();
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: /Save drawing/ })).toBeEnabled();
  assert.equal(await page.evaluate(() => typeof window.__paintDebug), 'undefined');
  assert.deepEqual(errors, []);
  console.log('Production preview opened the editor and enabled Save drawing.');
} finally {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}
