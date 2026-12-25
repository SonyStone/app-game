import { expect, test, type PaintPage } from './support/fixtures';

const at = { x: 560, y: 360 };

test('stamps copies while transforming: the original, one more, and the one in hand', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  await dab(paint);
  const before = await state(paint);
  const original = await ink(paint, at);

  await page.keyboard.press('ControlOrMeta+t');
  const bar = page.getByRole('toolbar', { name: 'Transform actions' });
  await bar.getByRole('button', { name: 'Stamp a copy' }).click();
  await drag(paint, at, { x: at.x + 150, y: at.y });
  await bar.getByRole('button', { name: 'Stamp a copy' }).click();
  await expect.poll(async () => (await state(paint)).layers.length).toBe(before.layers.length + 1);
  await drag(paint, { x: at.x + 150, y: at.y }, { x: at.x - 150, y: at.y });
  await bar.getByRole('button', { name: 'Done', exact: true }).click();
  await paint.waitSettled();

  const after = await state(paint);
  expect(after.layers.map(({ name }) => name).sort()).toEqual(['Layer 1', 'Layer 1 copy', 'Layer 1 copy']);
  for (const dx of [0, 150, -150]) {
    expect(await ink(paint, { x: at.x + dx, y: at.y }), `${dx}`).toEqual(original);
  }

  // Each copy is an undo step of its own.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await state(paint)).layers.length).toBe(before.layers.length + 1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await state(paint)).layers.length).toBe(before.layers.length);
  await paint.waitSettled();
  expect(await ink(paint, at)).toEqual(original);
});

test('Alt with a drag moves a copy, and Cancel drops only the one in hand', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  await dab(paint);
  const original = await ink(paint, at);
  const paper = await ink(paint, { x: at.x, y: at.y + 200 });

  await page.keyboard.press('ControlOrMeta+t');
  const bar = page.getByRole('toolbar', { name: 'Transform actions' });
  await expect(bar).toBeVisible();
  await page.keyboard.down('Alt');
  await drag(paint, at, { x: at.x + 150, y: at.y });
  await drag(paint, { x: at.x + 150, y: at.y }, { x: at.x, y: at.y + 150 });
  await page.keyboard.up('Alt');
  await expect.poll(async () => (await state(paint)).layers.length).toBe(2);
  await bar.getByRole('button', { name: 'Cancel' }).click();
  await expect(bar).toHaveCount(0);
  await paint.waitSettled();

  expect(await ink(paint, at)).toEqual(original);
  expect(await ink(paint, { x: at.x + 150, y: at.y })).toEqual(original);
  expect(await ink(paint, { x: at.x, y: at.y + 150 })).toEqual(paper);
  expect((await state(paint)).layers).toHaveLength(2);
});

test('the middle of the box moves the pixels, and another edit applies the transform first', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  await dab(paint);
  const original = await ink(paint, at);
  await page.keyboard.press('ControlOrMeta+t');
  const pivot = page.getByRole('slider', { name: 'Pivot' });
  await expect(page.getByRole('toolbar', { name: 'Transform actions' })).toBeVisible();
  await expect(pivot).toHaveCount(0);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 150, at.y, { steps: 6 });
  await page.mouse.up();

  await page.getByRole('button', { name: 'New layer', exact: true }).click();
  await expect.poll(async () => (await state(paint)).layers.length).toBe(2);
  await paint.waitSettled();
  await expect(page.getByRole('toolbar', { name: 'Transform actions' })).toHaveCount(0);
  await page.mouse.move(at.x, at.y + 200);
  expect(await ink(paint, { x: at.x + 150, y: at.y })).toEqual(original);
  expect(await ink(paint, at)).not.toEqual(original);

  await page.keyboard.press('ControlOrMeta+t');
  // The new layer has nothing to transform, which it says.
  paint.expectErrors([{ message: 'The active layer is empty.' }]);
  await expect(page.getByRole('alert')).toContainText('empty');
});

async function dab(paint: PaintPage) {
  await paint.page.mouse.move(at.x - 20, at.y);
  await paint.page.mouse.down();
  await paint.page.mouse.move(at.x + 20, at.y, { steps: 4 });
  await paint.page.mouse.up();
  await paint.waitSettled();
}

async function drag(paint: PaintPage, from: typeof at, to: typeof at) {
  await paint.page.mouse.move(from.x + 10, from.y + 3);
  await paint.page.mouse.down();
  await paint.page.mouse.move(to.x + 10, to.y + 3, { steps: 6 });
  await paint.page.mouse.up();
}

function state(paint: PaintPage) {
  return paint.page.evaluate(() => window.__paintDebug!.getState());
}

/** The color shown on the canvas at a point of the page. */
async function ink(paint: PaintPage, point: typeof at) {
  const { PNG } = await import('pngjs');
  const shot = PNG.sync.read(await paint.page.screenshot({ clip: { x: point.x, y: point.y, width: 1, height: 1 } }));
  return [...shot.data.subarray(0, 3)];
}
