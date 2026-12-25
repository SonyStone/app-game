import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startBrowserServer } from './server.mjs';

/**
 * GitHub's runners have no GPU. Chrome then offers a software WebGPU device, but unless the page is composited by the
 * same software Vulkan it cannot create the canvas image and drops the device moments after Paint starts.
 */
const softwareGraphics = ['--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader'];
const sampleAbr = fileURLToPath(new URL('../../../../packages/abr-parser/files/Basic_3.abr', import.meta.url));
const server = await startBrowserServer({ preview: true });
let browser;
try {
  browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : softwareGraphics)]
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.url);
  await page.locator('[data-part-kind="action:file"] button').first().click();
  await expect(page.getByRole('menuitem', { name: /Save drawing/ })).toBeEnabled().catch(async error => {
    // The item waits for the drawing engine, whose own message names the cause.
    const notices = await page.locator('[role="alert"]').allInnerTexts();
    throw new Error(`The drawing engine did not start. Paint shows: ${notices.join(' | ') || 'no message'}`, { cause: error });
  });
  await page.keyboard.press('Escape');
  await page.locator('[data-part-kind="action:brushes"] button').first().click();
  await page.locator('input[accept=".paintbrush,.abr"]').setInputFiles(sampleAbr);
  await expect(page.getByRole('listbox', { name: 'Basic_3 brushes' })).toBeVisible({ timeout: 10000 });
  await expect(page.locator('[role="alert"]')).toHaveCount(0);
  assert.equal(await page.evaluate(() => typeof window.__paintDebug), 'undefined');
  assert.deepEqual(errors, []);
  console.log('Production preview opened the editor, enabled Save drawing, and imported a .abr brush pack.');
} finally {
  try {
    await browser?.close();
  } finally {
    await server.close();
  }
}
