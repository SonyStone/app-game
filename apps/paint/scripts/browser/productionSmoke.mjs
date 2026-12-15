import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startBrowserServer } from './server.mjs';

const sampleAbr = fileURLToPath(new URL('../../../../packages/abr-parser/files/Basic_3.abr', import.meta.url));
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
  await page.keyboard.press('Escape');
  await page.locator('[data-part-kind="action:brushes"] button').first().click();
  await page.locator('input[accept=".paintbrush,.abr"]').setInputFiles(sampleAbr);
  await expect(page.getByRole('listbox', { name: 'Imported brushes' })).toBeVisible({ timeout: 10000 });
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
