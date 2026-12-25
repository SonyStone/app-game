import type { Page } from '@playwright/test';
import { expect, test } from './support/fixtures';

test('a part held by a finger lends its tool to the strokes drawn meanwhile', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const finger = await touch(page);
  const tool = () => page.evaluate(() => window.__paintDebug!.getState().tool);
  const eraser = await middle(page, 'ps-eraser');

  await stroke(page, 300);
  await finger.down(eraser);
  await expect.poll(tool).toBe('eraser');
  await stroke(page, 300);
  await stroke(page, 330);
  expect(await tool()).toBe('eraser');
  await finger.up();
  await expect.poll(tool).toBe('brush');

  // Held longer than a tap with nothing drawn, it is chosen for good; a tap takes it back.
  await finger.down(eraser);
  await expect.poll(tool).toBe('eraser');
  await finger.up();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  expect(await tool()).toBe('eraser');
  await finger.down(eraser);
  await finger.up();
  await expect.poll(tool).toBe('brush');

  // The clear color erases with the brush in use, and the color comes back.
  const clear = page.locator('[data-part="ps-clear"]').getByRole('button');
  await finger.down(await middle(page, 'ps-clear'));
  await expect(clear).toHaveAttribute('aria-pressed', 'true');
  await stroke(page, 360);
  await finger.up();
  await expect(clear).toHaveAttribute('aria-pressed', 'false');
});

test('in Zen mode the edge button held by the free hand erases, and tapped calls the menu', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const finger = await touch(page);
  const paintsClear = () => page.locator('[data-side] span[class*="clearColor"]').count();
  await page.keyboard.press('Tab');
  const box = (await page.getByRole('button', { name: 'Pen menu' }).boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  await stroke(page, 300);
  const painted = await page.evaluate(() => window.__paintDebug!.getLayerTileHashes());
  await finger.down(at);
  await expect.poll(paintsClear).toBe(1);
  await stroke(page, 300);
  await finger.up();
  await expect.poll(paintsClear).toBe(0);
  expect(await page.evaluate(() => window.__paintDebug!.getLayerTileHashes())).not.toEqual(painted);

  // Held without drawing it changes nothing, and it does not call the menu.
  await finger.down(at);
  await expect.poll(paintsClear).toBe(1);
  await finger.up();
  await expect.poll(paintsClear).toBe(0);
  await expect(page.locator('[data-pen-menu]')).toHaveCount(0);

  await finger.down(at);
  await finger.up();
  await expect(page.locator('[data-pen-menu]')).toBeVisible();
});

test('a tool key held while drawing gives the tool back, and a tap of it keeps the tool', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const tool = () => page.evaluate(() => window.__paintDebug!.getState().tool);

  await page.keyboard.down('e');
  await stroke(page, 300);
  await page.keyboard.up('e');
  await expect.poll(tool).toBe('brush');

  await page.keyboard.press('e');
  await stroke(page, 330);
  expect(await tool()).toBe('eraser');

  // A selection drawn under a held key stays while the eraser goes on.
  await page.keyboard.down('l');
  await page.mouse.move(420, 260);
  await page.mouse.down();
  for (const [x, y] of [[620, 260], [620, 420], [420, 420], [420, 262]] as const) {
    await page.mouse.move(x, y, { steps: 4 });
  }
  await page.mouse.up();
  await page.keyboard.up('l');
  await expect.poll(tool).toBe('eraser');
  await page.keyboard.press('l');
  await expect(page.getByRole('button', { name: 'Transform selection' })).toBeVisible();
});

async function stroke(page: Page, y: number) {
  await page.mouse.move(440, y);
  await page.mouse.down();
  await page.mouse.move(600, y, { steps: 6 });
  await page.mouse.up();
  await page.evaluate(() => window.__paintDebug!.waitSettled());
}

async function middle(page: Page, part: string) {
  const box = (await page.locator(`[data-part="${part}"]`).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** One finger on the page beside the mouse. */
async function touch(page: Page) {
  const client = await page.context().newCDPSession(page);
  return {
    down: (at: { x: number; y: number }) =>
      client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] }),
    up: () => client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  };
}
