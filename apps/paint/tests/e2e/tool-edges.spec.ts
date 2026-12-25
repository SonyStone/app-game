import { newAdjustmentSettings } from '@app-game/paint-core/adjustments';
import type { Page } from '@playwright/test';
import { expect, test, type PaintPage } from './support/fixtures';

const at = { x: 560, y: 360 };

test.describe('the fill without a selection', () => {
  test('takes any layer that holds paint, and says why another refuses', async ({ paint }) => {
    const { page } = paint;
    const { dispatch, active, painted, tap, settled } = await drawing(paint);
    const layer = (await active()).id;
    await dispatch('tool.choose', { tool: 'fill' });

    // An empty layer: everything in view, as one undo step.
    await tap(at);
    const flooded = await painted();
    expect(flooded).toBeGreaterThan(100_000);
    await page.keyboard.press('ControlOrMeta+z');
    await settled();
    expect(await painted()).toBe(0);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await settled();
    expect(await painted()).toBe(flooded);
    await page.keyboard.press('ControlOrMeta+z');
    await settled();

    // Transparent pixels locked: nothing to recolor on an empty layer.
    await dispatch('layer.toggleAlphaLock');
    await tap(at);
    expect(await painted()).toBe(0);
    await dispatch('layer.toggleAlphaLock');

    const refuses = async (label: string, message: string) => {
      const notice = page.getByRole('toolbar', { name: label });
      const { revision } = await settled();
      await tap(at);
      await expect(notice).toContainText(message);
      expect((await settled()).revision).toBe(revision);
      expect(await painted()).toBe(0);
      await notice.getByRole('button', { name: 'Close' }).click();
      await expect(notice).toHaveCount(0);
    };
    await dispatch('layer.setVisibility', { visible: false });
    await refuses('Hidden layer', 'is hidden, so it cannot be painted on');
    await dispatch('layer.setVisibility', { visible: true });
    await dispatch('layer.addGroup');
    await refuses('Folder selected', 'is a folder: select a layer in it to paint');
    await dispatch('layer.delete');
    await dispatch('layer.select', { id: layer });
    await dispatch('layer.action', { type: 'add-adjustment', settings: newAdjustmentSettings('curves'), clipping: true });
    await refuses('Adjustment selected', 'is an adjustment: paint on its mask');
  });

  test('stays inside a selection while there is one, and fills a mask with Hide', async ({ paint }) => {
    const { page } = paint;
    const { dispatch, painted, tap, settled } = await drawing(paint);
    await dispatch('tool.choose', { tool: 'lasso' });
    await dispatch('selection.setTool', { tool: 'rectangle' });
    await page.mouse.move(at.x - 60, at.y - 60);
    await page.mouse.down();
    await page.mouse.move(at.x + 60, at.y + 60, { steps: 4 });
    await page.mouse.up();
    await settled();
    await page.keyboard.press('g');
    await tap(at);
    const inside = await painted();
    expect(inside).toBeGreaterThan(120 * 120 * 0.9);
    expect(inside).toBeLessThan(120 * 120 * 1.1);
    // Outside the selection there is nothing to fill.
    await tap({ x: at.x + 200, y: at.y });
    expect(await painted()).toBe(inside);

    await dispatch('selection.deselect');
    await settled();
    expect(await page.evaluate(() => window.__paintDebug!.getState().tool)).toBe('fill');
    await dispatch('layer.addMask');
    await dispatch('layer.setMaskPaint', { paint: 'hide' });
    await tap(at);
    expect(await painted()).toBe(0);
    await page.keyboard.press('ControlOrMeta+z');
    await settled();
    expect(await painted()).toBe(inside);
  });
});

test('picking a layer goes through folders, clips and masks, past what does not show', async ({ paint }) => {
  const { page } = paint;
  const { dispatch, active, settled } = await drawing(paint);
  const rename = async (name: string) => dispatch('layer.setName', { name });
  const box = async () => {
    await page.mouse.move(at.x - 40, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 40, at.y, { steps: 5 });
    await page.mouse.up();
    await settled();
  };
  await page.keyboard.press('b');
  await rename('Base');
  await box();
  await dispatch('layer.add');
  await rename('Clipped');
  await dispatch('layer.toggleClip');
  await box();
  await dispatch('layer.add');
  await rename('Hidden');
  await box();
  await dispatch('layer.setVisibility', { visible: false });
  await dispatch('layer.add');
  await rename('Masked');
  await box();
  await dispatch('layer.addMask');
  await dispatch('layer.action', { type: 'update-mask', id: (await active()).id, patch: { inverted: true } });
  await dispatch('layer.action', { type: 'add-adjustment', settings: newAdjustmentSettings('hueSaturation') });
  await dispatch('layer.add');
  await rename('In folder');
  await box();
  await dispatch('layer.action', { type: 'group', ids: [(await active()).id] });

  const pick = async () => {
    await dispatch('layer.pick');
    await page.mouse.click(at.x, at.y);
    await settled();
    return (await active()).name;
  };
  expect([await pick(), await pick(), await pick(), await pick()]).toEqual(['In folder', 'Clipped', 'Base', 'In folder']);
  expect((await page.evaluate(() => window.__paintDebug!.getState())).activeTarget).toBe('layer');

  // Over nothing it goes on waiting, and Escape puts it away: the next stroke paints.
  await dispatch('layer.pick');
  await page.mouse.click(at.x + 300, at.y + 200);
  await page.keyboard.press('Escape');
  const { revision } = await settled();
  await box();
  expect((await settled()).revision).toBeGreaterThan(revision);
});

test('a held tool never sticks: not through another window, Escape, the pen menu or another layer', async ({ paint }) => {
  const { page } = paint;
  const { dispatch, settled } = await drawing(paint);
  await page.keyboard.press('b');
  const tool = () => page.evaluate(() => window.__paintDebug!.getState().tool);
  const stroke = async (y: number) => {
    await page.mouse.move(at.x - 60, y);
    await page.mouse.down();
    await page.mouse.move(at.x + 60, y, { steps: 5 });
    await page.mouse.up();
    await settled();
  };
  await stroke(at.y);

  const interruptions: [string, () => Promise<unknown>][] = [
    ['blur', () => page.evaluate(() => window.dispatchEvent(new Event('blur')))],
    ['Escape', () => page.keyboard.press('Escape')],
    ['another layer', () => dispatch('layer.add')],
    ['the pen menu', async () => {
      await page.mouse.click(at.x, at.y, { button: 'right' });
      await expect(page.locator('[data-pen-menu]')).toBeVisible();
      await page.keyboard.press('q');
      await expect(page.locator('[data-pen-menu]')).toHaveCount(0);
    }],
    ['undo', () => page.keyboard.press('ControlOrMeta+z')]
  ];
  for (const [name, interrupt] of interruptions) {
    await page.keyboard.down('e');
    await stroke(at.y);
    expect(await tool(), name).toBe('eraser');
    await interrupt();
    await page.keyboard.up('e');
    await expect.poll(tool, { message: `after ${name}` }).toBe('brush');
  }

  // Let go in the middle of a stroke, the stroke ends as it began.
  await page.keyboard.down('e');
  await page.mouse.move(at.x - 60, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x, at.y, { steps: 3 });
  await page.keyboard.up('e');
  expect(await tool()).toBe('eraser');
  await page.mouse.move(at.x + 60, at.y, { steps: 3 });
  await page.mouse.up();
  await expect.poll(tool).toBe('brush');
});

test('single keys type in fields and leave the tools alone', async ({ paint }) => {
  const { page } = paint;
  await drawing(paint);
  const snapshot = () =>
    page.evaluate(() => {
      const { tool, brush, camera, layers } = window.__paintDebug!.getState();
      return { tool, brush: brush.id, size: brush.size, mirrored: camera.mirrored, layers: layers.length };
    });
  const before = await snapshot();

  await page.locator('[data-part="ps-hex"] input').click();
  await page.keyboard.type(',./mebc');
  expect(await snapshot()).toEqual(before);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /^Layer properties for/ }).click();
  await page.getByRole('button', { name: 'Rename layer' }).click();
  await page.getByRole('textbox', { name: 'Layer name' }).fill('');
  await page.keyboard.type('m, e/c. b');
  expect(await snapshot()).toEqual(before);
  await page.keyboard.press('Enter');
  await expect
    .poll(() => page.evaluate(() => window.__paintDebug!.getState().layers.map(({ name }) => name)))
    .toEqual(['m, e/c. b']);
  await page.keyboard.press('Escape');

  await page.locator('[data-part="ps-size"] input').click();
  await page.keyboard.type('1.5/,m');
  expect(await snapshot()).toEqual(before);
  await page.keyboard.press('Escape');

  // Out of the field they are commands again.
  await page.mouse.move(at.x, at.y);
  await page.keyboard.press('m');
  await expect.poll(async () => (await snapshot()).mirrored).toBe(true);
});

/** The open editor with an empty layer, and what these tests do to it. */
async function drawing(paint: PaintPage) {
  const { page } = paint;
  await paint.goto();
  const settled = () => page.evaluate(() => window.__paintDebug!.waitSettled({ persisted: false }));
  return {
    settled,
    dispatch: async (id: string, params?: unknown) => {
      const outcome = await page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
      await settled();
      return outcome;
    },
    active: () => activeLayer(page),
    /** How many pixels of the picture show paint. */
    painted: () =>
      page.evaluate(async () => {
        const { canvas } = await window.__paintDebug!.waitSettled({ persisted: false });
        return (await window.__paintDebug!.readComposedPixels({ x: 0, y: 0, width: canvas.width, height: canvas.height })).nonZero;
      }),
    tap: async (point: { x: number; y: number }) => {
      await page.mouse.click(point.x, point.y);
      await settled();
    }
  };
}

function activeLayer(page: Page) {
  return page.evaluate(() => {
    const { activeId, layers } = window.__paintDebug!.getState();
    return layers.find(({ id }) => id === activeId)!;
  });
}
