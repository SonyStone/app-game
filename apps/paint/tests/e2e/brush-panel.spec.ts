import { expect, test, type PaintPage } from './support/fixtures';

test('the panel draws the latest stroke again as its brush is edited', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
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

test('a stroke of another brush does not follow the settings, and a stroke drawn meanwhile does', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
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

test('the library goes with a tap that paints nothing, and stays to be drawn beside once kept', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
  const panel = page.locator('[data-brush-panel]');
  const blank = await hash(paint);
  await page.getByRole('button', { name: 'Brushes', exact: true }).click();
  await panel.getByRole('option', { name: 'Hard ink' }).click();
  await expect(panel.getByRole('option', { name: 'Hard ink' })).toHaveAttribute('aria-selected', 'true');
  await page.mouse.click(1000, 640);
  await expect(panel).toHaveCount(0);
  expect(await hash(paint)).toBe(blank);

  await page.getByRole('button', { name: 'Brushes', exact: true }).click();
  await panel.getByRole('button', { name: 'Keep open' }).click();
  await stroke(paint, 620);
  expect(await hash(paint)).not.toBe(blank);
  await expect(panel).toBeVisible();
  await page.keyboard.press('.');
  await expect(panel.getByRole('option', { name: 'Hard ink' })).toHaveAttribute('aria-selected', 'false');
  await panel.getByRole('button', { name: 'Search' }).click();
  await panel.getByRole('searchbox').fill('eras');
  await expect(panel.getByRole('option')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await paint.assertNoUnexpectedErrors();
});

test('is drawn to size by its edges, takes more columns, and keeps its size', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
  const panel = page.locator('[data-brush-panel]');
  const columns = () =>
    panel.getByRole('option').evaluateAll((options) => new Set(options.map((option) => option.getBoundingClientRect().left)).size);
  const drag = async (edge: string, dx: number, dy: number) => {
    const box = (await panel.locator(`[data-edge="${edge}"]`).boundingBox())!;
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 });
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
    await page.mouse.up();
  };
  const settled = () => expect.poll(() => panel.locator('canvas:not([data-preview-state="ready"])').count()).toBe(0);

  await page.getByRole('button', { name: 'Brushes', exact: true }).click();
  await settled();
  const before = (await panel.boundingBox())!;
  expect(await columns()).toBe(2);
  const drawn = await panel.locator('canvas').evaluateAll((all) => all.map((canvas) => (canvas as HTMLCanvasElement).toDataURL()));
  await drag('bottom right', 170, -120);
  const larger = (await panel.boundingBox())!;
  expect(larger).toMatchObject({ x: before.x, y: before.y, width: before.width + 170, height: before.height - 120 });
  expect(await columns()).toBe(3);
  await drag('left', 60, 0);
  const moved = (await panel.boundingBox())!;
  expect(moved).toMatchObject({ x: before.x + 60, width: larger.width - 60 });
  await drag('right', -900, 0);
  expect(await columns()).toBe(1);
  expect((await panel.boundingBox())!.width).toBeGreaterThanOrEqual(240);
  // The samples are those that were there: a new size draws none of them anew.
  expect(await panel.locator('canvas').evaluateAll((all) => all.map((canvas) => (canvas as HTMLCanvasElement).toDataURL()))).toEqual(drawn);

  const size = (await panel.boundingBox())!;
  await paint.goto('worker');
  await page.getByRole('button', { name: 'Brushes', exact: true }).click();
  expect((await panel.boundingBox())!).toMatchObject({ width: size.width, height: size.height });
  await paint.assertNoUnexpectedErrors();
});

test('opens with every sample there in its first frame, on a brush far down its set', async ({ paint }) => {
  const { page } = paint;
  await open(paint);
  await page.evaluate(() => window.__paintDebug!.dispatch('brush.usePreset', { id: 'builtin:eraser' }));
  await paint.waitSettled();
  const panel = page.locator('[data-brush-panel]');
  // Low enough that the set has to scroll.
  await page.evaluate(() => {
    const options = JSON.parse(localStorage.getItem('paint:workspace.options') ?? '{}');
    localStorage.setItem('paint:workspace.options', JSON.stringify({ ...options, brushPanel: { width: 300, height: 300 } }));
  });
  await paint.goto('worker');
  const firstFrame = () =>
    page.evaluate(async () => {
      document.querySelector<HTMLButtonElement>('[data-part-kind="action:brushes"] button')!.click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => setTimeout(resolve));
      const list = document.querySelector('[data-brush-panel] [role="listbox"]')!.getBoundingClientRect();
      const inSight = [...document.querySelectorAll('[data-brush-panel] [role="option"]')].filter((option) => {
        const { top, bottom } = option.getBoundingClientRect();
        return bottom > list.top && top < list.bottom;
      });
      return {
        states: [...new Set(inSight.map((option) => option.querySelector('canvas')!.dataset.previewState))],
        current: inSight.some((option) => option.getAttribute('aria-selected') === 'true')
      };
    });

  // Drawn for the first time, then out of reach of the worker once the panel opens again.
  expect((await firstFrame()).current).toBe(true);
  // Those scrolled out of sight never leave "waiting".
  await expect.poll(() => panel.locator('canvas[data-preview-state="pending"]').count()).toBe(0);
  await expect(panel.locator('[aria-selected="true"] canvas')).toHaveAttribute('data-preview-state', 'ready');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect(await firstFrame()).toEqual({ states: ['ready'], current: true });
  await paint.assertNoUnexpectedErrors();
});

async function open(paint: PaintPage) {
  await paint.page.addInitScript(() => {
    localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active: 'photoshop' }));
    localStorage.setItem('paint:prefs.palmRejection', JSON.stringify({ hand: 'right' }));
  });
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
