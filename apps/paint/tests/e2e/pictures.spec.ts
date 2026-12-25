import { PNG } from 'pngjs';
import { expect, test, type PaintPage } from './support/fixtures';
import { installFakeShell, sharedByPaint, shareWithPaint } from './support/fakeShell';

test('a screenshot shared from another app opens beside the drawing, and goes back marked up at its own size', async ({ paint }) => {
  const { page } = paint;
  await installFakeShell(page);
  await paint.goto();
  await stroke(paint, { x: 500, y: 360 }, { x: 620, y: 380 });
  const drawn = await state(paint);

  await shareWithPaint(page, 'Screenshot 1.png', picture(1400, 900, [40, 120, 200]));
  const bar = page.getByRole('toolbar', { name: 'Picture' });
  await expect(bar).toBeVisible();
  await paint.waitSettled();
  const opened = await state(paint);
  expect(opened.layers.map(({ name }) => name)).toEqual([drawn.layers[0]!.name, 'Screenshot 1', expect.any(String)]);
  expect(opened.activeId).toBe(opened.layers.at(-1)!.id);
  // The view moved to free canvas: what was drawn is not under the picture.
  expect(opened.camera).not.toEqual(drawn.camera);

  await stroke(paint, { x: 500, y: 360 }, { x: 620, y: 380 });
  await bar.getByRole('button', { name: 'Share picture' }).click();
  await expect.poll(async () => (await sharedByPaint(page)).length).toBe(1);
  const [shared] = await sharedByPaint(page);
  expect(shared!.name).toBe('Screenshot 1.png');
  const result = PNG.sync.read(shared!.png);
  expect([result.width, result.height]).toEqual([1400, 900]);
  expect([...result.data.subarray(0, 3)]).toEqual([40, 120, 200]);
  const painted = count(result, ([r, g, b]) => Math.abs(r - 40) + Math.abs(g - 120) + Math.abs(b - 200) > 30);
  expect(painted).toBeGreaterThan(500);

  // Closing leaves the pixels and gives the export back to the view.
  await bar.getByRole('button', { name: 'Close picture' }).click();
  await expect(bar).toHaveCount(0);
  expect((await state(paint)).layers).toHaveLength(3);
});

test('File → Open takes a picture without replacing the drawing, and Zen mode keeps its bar', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  await stroke(paint, { x: 500, y: 360 }, { x: 620, y: 380 });
  await page.keyboard.press('Tab');
  await page.keyboard.press('q');
  await page.locator('[data-part="pen-file"] button').click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('menuitem', { name: /Open drawing/ }).click()
  ]);
  await chooser.setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: picture(300, 200, [200, 60, 60]) });
  await expect(page.getByRole('toolbar', { name: 'Picture' })).toBeVisible();
  await paint.waitSettled();
  expect((await state(paint)).layers).toHaveLength(3);

  // The bar goes with the picture out of view, and comes back with it.
  await page.keyboard.down('Space');
  await stroke(paint, { x: 200, y: 360 }, { x: 1240, y: 360 });
  await stroke(paint, { x: 100, y: 360 }, { x: 1240, y: 360 });
  await expect(page.getByRole('toolbar', { name: 'Picture' })).toHaveCount(0);
  await stroke(paint, { x: 1240, y: 360 }, { x: 100, y: 360 });
  await page.keyboard.up('Space');
  await expect(page.getByRole('toolbar', { name: 'Picture' })).toBeVisible();
});

async function stroke(paint: PaintPage, from: { x: number; y: number }, to: { x: number; y: number }) {
  await paint.page.mouse.move(from.x, from.y);
  await paint.page.mouse.down();
  await paint.page.mouse.move(to.x, to.y, { steps: 5 });
  await paint.page.mouse.up();
  await paint.waitSettled();
}

function state(paint: PaintPage) {
  return paint.page.evaluate(() => window.__paintDebug!.getState());
}

function picture(width: number, height: number, [r, g, b]: [number, number, number]) {
  const png = new PNG({ width, height });
  for (let at = 0; at < png.data.length; at += 4) {
    png.data.set([r, g, b, 255], at);
  }

  return PNG.sync.write(png);
}

function count(png: PNG, matches: (color: [number, number, number]) => boolean) {
  let found = 0;
  for (let at = 0; at < png.data.length; at += 4) {
    found += matches([png.data[at]!, png.data[at + 1]!, png.data[at + 2]!]) ? 1 : 0;
  }

  return found;
}
