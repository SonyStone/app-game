import type { Locator, Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

/** A press dragged off a button that opens something chooses in it with the same stroke. */

test('one stroke from a button of the Procreate-like bar chooses in what it opens', async ({ paint }) => {
  const { page } = paint;
  await procreate(paint);
  const state = () => page.evaluate(() => window.__paintDebug!.getState());
  const part = (id: string) => page.locator(`[data-part="pc-${id}"]`);
  const opened = page.locator('[data-owned]');
  await drag(page, { x: 500, y: 360 }, { x: 640, y: 380 });
  await paint.waitSettled({ persisted: false });

  // The color wheel takes the point the stroke is let go at.
  const { color } = (await state()).brush;
  await stroke(page, part('color'), part('color-disc'), { x: 0.75, y: 0.32 });
  await expect.poll(async () => (await state()).brush.color).not.toBe(color);

  // Painting puts the folder away, as ever.
  await drag(page, { x: 500, y: 460 }, { x: 640, y: 480 });
  await expect(opened).toHaveCount(0);

  await stroke(page, part('layers'), page.getByRole('button', { name: 'New layer', exact: true }));
  await expect.poll(async () => (await state()).layers.length).toBe(2);
  await page.keyboard.press('Escape');
  await expect(opened).toHaveCount(0);

  // A value on the way is slid only along; the stroke opens the folder and slides in one.
  const opacity = part('layers-opacity');
  await press(page, part('layers'));
  await opacity.waitFor();
  const box = (await opacity.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 8, y, { steps: 6 });
  await page.mouse.move(box.x + 12, y, { steps: 6 });
  await page.mouse.up();
  const faded = async () => (await state()).layers.at(-1)!.opacity;
  await expect.poll(faded).toBeLessThan(0.95);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(faded).toBe(1);
  await page.keyboard.press('Escape');

  // A menu opened by the release stays open: the browser's click beside it does not count.
  await stroke(page, part('layers'), part('layers-blend').getByRole('button').first());
  await page.getByRole('option', { name: 'Multiply' }).click();
  await expect.poll(async () => (await state()).layers.at(-1)!.blend).toBe('multiply');
  await page.keyboard.press('Escape');

  // A command that needs the user's own gesture, such as choosing a file, has one.
  const chooser = page.waitForEvent('filechooser');
  await stroke(page, part('file'), page.getByRole('menuitem', { name: /Place image/ }));
  await chooser;
  await paint.assertNoUnexpectedErrors();
});

test('a press that comes back is a click, and one let go beside everything leaves the folder open', async ({ paint }) => {
  const { page } = paint;
  await procreate(paint);
  const layers = page.locator('[data-part="pc-layers"]');
  const opened = page.locator('[data-owned]');
  const count = () => page.evaluate(() => window.__paintDebug!.getState().layers.length);

  // A slip within the button's edge is a tap.
  const { x, y, width, height } = (await layers.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height - 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2, y + height / 2, { steps: 3 });
  await page.mouse.up();
  await expect(opened).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(opened).toHaveCount(0);

  await press(page, layers);
  await expect(opened).toBeVisible();
  await page.mouse.move(400, 500, { steps: 6 });
  await page.mouse.up();
  await expect(opened).toBeVisible();
  expect(await count()).toBe(1);
  expect(await page.evaluate(() => window.__paintDebug!.getState().canUndo)).toBe(false);

  // Back on the button the same press closes what it opened.
  await page.keyboard.press('Escape');
  await press(page, layers);
  await expect(opened).toBeVisible();
  await page.mouse.move(x + width / 2, y + height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(opened).toHaveCount(0);
});

test('a finger strokes from a button too, and a lost touch chooses nothing', async ({ paint }) => {
  const { page } = paint;
  await procreate(paint);
  const layers = page.locator('[data-part="pc-layers"]');
  const add = page.getByRole('button', { name: 'New layer', exact: true });
  const count = () => page.evaluate(() => window.__paintDebug!.getState().layers.length);
  const client = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', at?: { x: number; y: number }) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] });

  for (const end of ['touchCancel', 'touchEnd'] as const) {
    const from = await middle(layers);
    await touch('touchStart', from);
    await touch('touchMove', { x: from.x, y: from.y + 40 });
    await add.waitFor();
    const to = await middle(add);
    await touch('touchMove', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
    await touch('touchMove', to);
    await expect(page.locator('[data-pointed]')).toHaveCount(1);
    await touch(end);
    await expect(page.locator('[data-pointed]')).toHaveCount(0);
    await expect.poll(count).toBe(end === 'touchEnd' ? 2 : 1);
    await page.keyboard.press('Escape');
  }
});

async function procreate(paint: PaintPage) {
  await paint.goto();
  await paint.page.evaluate(() => window.__paintDebug!.dispatch('workspace.switch', { id: 'procreate' }));
  await expect(paint.page.locator('[data-part="pc-layers"]')).toBeVisible();
}

async function middle(target: Locator, at = { x: 0.5, y: 0.5 }) {
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width * at.x, y: box.y + box.height * at.y };
}

/** Presses the button of `part` and drags the press off it. */
async function press(page: Page, part: Locator) {
  const from = await middle(part);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 40, { steps: 4 });
}

async function stroke(page: Page, part: Locator, target: Locator, at?: { x: number; y: number }) {
  await press(page, part);
  await target.waitFor();
  const to = await middle(target, at);
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}
