import type { Page } from '@playwright/test';
import { expect, test } from './support/fixtures';

/** Short ways between things in use: the last brush and color, an upright view, a transform's end, a layer in a long list. */

const at = { x: 560, y: 360 };

test('keys and the pen menu go back to the brushes and the colors painted with', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const brush = () => page.evaluate(() => window.__paintDebug!.getState().brush);
  const dispatch = (id: string, params: unknown) =>
    page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
  const line = async (y: number) => {
    await drag(page, { x: 480, y }, { x: 600, y });
    await paint.waitSettled({ persisted: false });
  };

  for (const id of ['builtin:airbrush', 'builtin:hard-ink', 'builtin:soft-round']) {
    await dispatch('brush.usePreset', { id });
  }

  await page.keyboard.press('Backquote');
  await expect.poll(async () => (await brush()).id).toBe('builtin:hard-ink');
  await page.keyboard.press('Backquote');
  await expect.poll(async () => (await brush()).id).toBe('builtin:soft-round');
  await page.keyboard.press('Shift+Backquote');
  await expect.poll(async () => (await brush()).id).toBe('builtin:airbrush');

  await dispatch('color.set', { color: '#c04030' });
  await line(300);
  await dispatch('color.set', { color: '#3060b0' });
  await line(320);
  // Colors that were only looked at do not count.
  await dispatch('color.set', { color: '#11aa22' });
  await dispatch('color.remember', { color: '#11aa22' });
  await page.keyboard.press('Shift+X');
  await expect.poll(async () => (await brush()).color).toBe('#3060b0');
  await page.keyboard.press('Shift+X');
  await expect.poll(async () => (await brush()).color).toBe('#c04030');

  const last = page.locator('[data-part="pen-last-color"]').getByRole('button');
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(last).toHaveAccessibleName('Last color: #3060b0');
  await expect(page.locator('[data-part="pen-color-before"]').getByRole('button')).toBeEnabled();
  await last.click();
  await expect(page.locator('[data-pen-menu]')).toHaveCount(0);
  await expect.poll(async () => (await brush()).color).toBe('#3060b0');
});

test('two fingers bring the view back upright, and a pinch does not tilt it', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const camera = () => page.evaluate(() => window.__paintDebug!.getState().camera);
  await twist(page, { degrees: 3, scale: 1.5 });
  await expect.poll(async () => (await camera()).zoom).toBeGreaterThan(1.3);
  expect((await camera()).angle).toBe(0);

  await twist(page, { degrees: 30 });
  await expect.poll(async () => (await camera()).angle).toBeCloseTo(Math.PI / 6, 2);
  await twist(page, { degrees: -27 });
  await expect.poll(async () => (await camera()).angle).toBe(0);
});

test('a tap beside the box applies the transform; one by a handle or a drag does not', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const done = page.getByRole('toolbar', { name: 'Transform actions' }).getByRole('button', { name: 'Done', exact: true });
  await drag(page, { x: 500, y: 340 }, { x: 620, y: 380 });
  await paint.waitSettled({ persisted: false });
  const before = await page.evaluate(() => window.__paintDebug!.getDocumentHash());
  await page.keyboard.press('ControlOrMeta+t');
  await expect(done).toBeVisible();
  await drag(page, { x: 560, y: 360 }, { x: 600, y: 400 });

  const handle = (await page.getByLabel('Rotate handle').boundingBox())!;
  await page.mouse.click(handle.x + 24, handle.y + 10);
  await expect(done).toBeVisible();
  await drag(page, { x: 330, y: 400 }, { x: 380, y: 430 });
  await expect(done).toBeVisible();

  await page.mouse.click(330, 400);
  await expect(done).toBeHidden();
  await paint.waitSettled({ persisted: false });
  expect(await page.evaluate(() => window.__paintDebug!.getDocumentHash())).not.toBe(before);
});

test('a long list of layers opens at the active one and follows a layer chosen by its paint', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const dispatch = (id: string, params?: unknown) =>
    page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
  const layers = () => page.evaluate(() => window.__paintDebug!.getState().layers.map(({ id }) => id));
  await drag(page, { x: 500, y: 360 }, { x: 620, y: 360 });
  for (let count = 0; count < 39; count += 1) {
    await dispatch('layer.add');
  }

  const ids = await layers();
  const shows = (id: string) =>
    page.getByRole('list', { name: 'Layers' }).last().evaluate((list, id) => {
      const tile = list.querySelector(`[data-layer-tile="${id}"]`)!.getBoundingClientRect();
      const { top, bottom } = list.getBoundingClientRect();
      return tile.top >= top - 1 && tile.bottom <= bottom + 1;
    }, id);
  await expect.poll(() => shows(ids.at(-1)!)).toBe(true);
  expect(await shows(ids[0]!)).toBe(false);

  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.locator('[data-part="pen-layer-here"]').getByRole('button').click();
  await expect.poll(() => shows(ids[0]!)).toBe(true);
  // The menu stays for the layer below; the pen leaves it.
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pen-menu]')).toHaveCount(0);

  // In Zen mode the list only comes with the menu.
  await page.mouse.move(at.x, at.y);
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-panel]')).toHaveCount(0);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.locator('[data-part="pen-layers"]').getByRole('button').first().click();
  await expect.poll(() => shows(ids[0]!)).toBe(true);
});

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

/** Twists and spreads two fingers around the middle of the view. */
async function twist(page: Page, { degrees, scale = 1 }: { degrees: number; scale?: number }) {
  const client = await page.context().newCDPSession(page);
  const fingers = (part: number) =>
    [0, Math.PI].map((side, id) => {
      const angle = side + (degrees * part * Math.PI) / 180;
      const radius = 80 * (1 + (scale - 1) * part);
      return { id, x: at.x + radius * Math.cos(angle), y: at.y + radius * Math.sin(angle) };
    });
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(0) });
  for (let step = 1; step <= 8; step += 1) {
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(step / 8) });
  }

  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await client.detach();
}
