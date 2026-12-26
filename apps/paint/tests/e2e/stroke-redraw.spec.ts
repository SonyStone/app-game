import { defaultBrush, type Brush } from '@app-game/paint-core/brush';
import { expect, test, type PaintPage } from './support/fixtures';

test('draws the latest stroke again as another brush would, and back exactly as it was', async ({ paint }) => {
  await paint.goto('worker');
  const { page } = paint;
  await stroke(paint, 260);
  const below = await hash(paint);
  await stroke(paint, 420);
  const drawn = await hash(paint);

  expect(await redraw(paint, { size: 90, opacity: 0.5 })).toBe('committed');
  const changed = await hash(paint);
  expect(changed).not.toBe(drawn);
  expect(await redraw(paint, { size: 12 })).toBe('committed');
  expect(await redraw(paint)).toBe('committed');
  expect(await hash(paint)).toBe(drawn);

  await page.keyboard.press('ControlOrMeta+z');
  expect(await hash(paint)).toBe(below);
  await paint.assertNoUnexpectedErrors();
});

/** Draws a wavy line across the view at height `y`. */
async function stroke({ page, waitSettled }: PaintPage, y: number) {
  await page.mouse.move(420, y);
  await page.mouse.down();
  for (let step = 1; step <= 24; step += 1) {
    await page.mouse.move(420 + step * 16, y + Math.sin(step / 3) * 40);
  }

  await page.mouse.up();
  await waitSettled();
}

async function redraw({ page }: PaintPage, patch?: Partial<Brush>) {
  const brush = patch && { ...defaultBrush(), ...patch };
  return page.evaluate(async (brush) => (await window.__paintDebug!.dispatch('stroke.redraw', { brush })).status, brush);
}

async function hash({ page, waitSettled }: PaintPage) {
  await waitSettled();
  return page.evaluate(() => window.__paintDebug!.getDocumentHash());
}
