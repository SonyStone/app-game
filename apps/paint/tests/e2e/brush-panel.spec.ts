import { expect, test, type PaintPage } from './support/fixtures';

for (const look of ['side', 'card'] as const) {
  test(`the ${look} panel draws the latest stroke again as its brush is edited`, async ({ paint }) => {
    const { page } = paint;
    await open(paint, look);
    await stroke(paint);
    const drawn = await hash(paint);
    const panel = page.locator('[data-brush-panel]');

    await page.getByRole('button', { name: 'Brush settings', exact: true }).click();
    await expect(panel).toHaveAccessibleName('Brush settings');
    // Nothing changed yet, so neither does the stroke.
    expect(await hash(paint)).toBe(drawn);
    await dragSize(paint);
    await expect.poll(() => hash(paint)).not.toBe(drawn);
    const size = await brushSize(paint);
    expect(size).toBeGreaterThan(40);
    await panel.getByRole('button', { name: 'Cancel' }).click();
    await expect(panel).toHaveCount(0);
    await expect.poll(() => hash(paint)).toBe(drawn);
    expect(await brushSize(paint)).toBeLessThan(size);

    await page.getByRole('button', { name: 'Brush settings', exact: true }).click();
    await dragSize(paint);
    await expect.poll(() => hash(paint)).not.toBe(drawn);
    await panel.getByRole('button', { name: 'Done' }).click();
    await expect(panel).toHaveCount(0);
    const kept = await hash(paint);
    expect(kept).not.toBe(drawn);
    // The edited stroke is one undo step, as it was.
    await page.keyboard.press('ControlOrMeta+z');
    await paint.waitSettled();
    expect(await page.evaluate(() => window.__paintDebug!.getState().canUndo)).toBe(false);
    await paint.assertNoUnexpectedErrors();
  });
}

test('a stroke of another brush does not follow the settings, and a stroke drawn meanwhile does', async ({ paint }) => {
  const { page } = paint;
  await open(paint, 'side');
  await stroke(paint);
  await page.evaluate(() => window.__paintDebug!.dispatch('brush.usePreset', { id: 'builtin:pencil' }));
  await paint.waitSettled();
  const drawn = await hash(paint);
  await page.getByRole('button', { name: 'Brush settings', exact: true }).click();
  await expect(page.getByText('Draw a stroke to try the brush')).toBeVisible();
  await dragSize(paint);
  await paint.waitSettled();
  expect(await hash(paint)).toBe(drawn);

  await stroke(paint, 560);
  await expect(page.getByText('Draw a stroke to try the brush')).toHaveCount(0);
  await expect(page.locator('[data-brush-panel]')).toBeVisible();
  const own = await hash(paint);
  await dragSize(paint, -60);
  await expect.poll(() => hash(paint)).not.toBe(own);
  await paint.assertNoUnexpectedErrors();
});

test('the card’s library goes with a tap that paints nothing; the side panel stays and finds brushes', async ({ paint }) => {
  const { page } = paint;
  await open(paint, 'card');
  const panel = page.locator('[data-brush-panel]');
  const blank = await hash(paint);
  await page.getByRole('button', { name: 'Brushes', exact: true }).click();
  await panel.getByRole('option', { name: 'Hard ink' }).click();
  await expect(panel.getByRole('option', { name: 'Hard ink' })).toHaveAttribute('aria-selected', 'true');
  await page.mouse.click(900, 600);
  await expect(panel).toHaveCount(0);
  expect(await hash(paint)).toBe(blank);

  await page.getByRole('button', { name: 'Brushes', exact: true }).click();
  await panel.getByRole('button', { name: 'B', exact: true }).click();
  await expect(panel).toHaveAttribute('data-look', 'side');
  await stroke(paint);
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Search' }).click();
  await panel.getByRole('searchbox').fill('eras');
  await expect(panel.getByRole('option')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await paint.assertNoUnexpectedErrors();
});

async function open(paint: PaintPage, look: 'side' | 'card') {
  await paint.page.addInitScript((brushPanel) => {
    localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active: 'photoshop' }));
    localStorage.setItem('paint:prefs.palmRejection', JSON.stringify({ hand: 'right' }));
    if (!localStorage.getItem('paint:workspace.options')) {
      localStorage.setItem('paint:workspace.options', JSON.stringify({ brushPanel }));
    }
  }, look);
  await paint.goto('worker');
}

async function stroke({ page, waitSettled }: PaintPage, y = 420) {
  await page.mouse.move(620, y);
  await page.mouse.down();
  for (let step = 1; step <= 20; step += 1) {
    await page.mouse.move(620 + step * 14, y + Math.sin(step / 3) * 40);
  }

  await page.mouse.up();
  await waitSettled();
}

/** Drags the panel's Size slider by `dx` in steps, as a pen does. */
async function dragSize({ page, waitSettled }: PaintPage, dx = 70) {
  const slider = page.locator('[data-brush-panel]').getByRole('slider', { name: 'Size' });
  const box = (await slider.boundingBox())!;
  const at = { x: box.x + box.width * 0.4, y: box.y + box.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(at.x + (dx * step) / 10, at.y);
  }

  await page.mouse.up();
  await waitSettled();
}

const brushSize = ({ page }: PaintPage) => page.evaluate(() => window.__paintDebug!.getState().brush.size);

async function hash({ page, waitSettled }: PaintPage) {
  await waitSettled();
  return page.evaluate(() => window.__paintDebug!.getDocumentHash());
}
