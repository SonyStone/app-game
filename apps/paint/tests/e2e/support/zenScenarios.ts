import type { Page } from '@playwright/test';
import { expect } from './fixtures';
import { sharedByPaint, shareWithPaint } from './fakeShell';
import { UxScenarioTracer, type UxPoint, type UxScenarioResult } from './uxProfiler';

/** How many scenarios {@link runZenScenarios} measures. */
export const zenScenarioCount = 16;

/**
 * The audit's scenarios in Zen mode, where the pen menu is the only interface: each starts with the board hidden and
 * nothing open, and calls the menu to the work point. Ids and pars are those of the workspaces' scenarios, so that the
 * reports set them side by side. Runs in the Android app (see `installFakeShell`), on a page already in Zen mode whose active layer holds a stroke at `origin`.
 */
export async function runZenScenarios(
  page: Page,
  origin: UxPoint,
  createSampleImagePng: (width: number, height: number) => Buffer
): Promise<UxScenarioResult[]> {
  const results: UxScenarioResult[] = [];
  const menu = page.locator('[data-pen-menu]');
  const part = (id: string) => page.locator(`[data-part="pen-${id}"]`);
  const button = (id: string) => part(id).getByRole('button').first();
  const state = () => page.evaluate(() => window.__paintDebug!.getState());
  const settled = () => page.evaluate(() => window.__paintDebug!.waitSettled());
  const scenario = async (
    [id, title, category, par]: [string, string, UxScenarioResult['category'], number],
    run: (t: UxScenarioTracer) => Promise<void>
  ) => {
    const t = new UxScenarioTracer(page, { id, title, category, workspace: 'zen', par, origin });
    await run(t);
    results.push(t.finish());
    for (let open = 0; open < 3; open += 1) {
      await page.keyboard.press('Escape');
    }
    await page.evaluate(() => window.__paintDebug!.dispatch('selection.deselect', undefined));
    await page.keyboard.press('b');
    await settled();
    await expect(page.locator('[data-panel]')).toHaveCount(0);
  };
  const stroke = (y: number) => [
    { x: origin.x - 60, y },
    { x: origin.x + 60, y }
  ];

  await scenario(['undo', 'Undo last stroke', 'core', 1], async (t) => {
    await t.callPenMenu();
    await t.click('Undo', 'tap', button('undo'));
    await expect.poll(async () => (await state()).canRedo).toBe(true);
    await page.keyboard.press('ControlOrMeta+Shift+z');
  });
  await scenario(['eraser', 'Switch to Eraser', 'core', 1], async (t) => {
    await t.callPenMenu();
    await t.click('Eraser', 'tap', button('eraser'));
    await expect.poll(async () => (await state()).tool).toBe('eraser');
    await expect(menu).toHaveCount(0);
  });
  await scenario(['brush-size', 'Adjust brush size', 'core', 1], async (t) => {
    const { size } = (await state()).brush;
    await t.callPenMenu();
    await t.dragBy('Size slider', 'drag', part('size').getByRole('slider'), 40, 0);
    await expect.poll(async () => (await state()).brush.size).not.toBe(size);
  });
  await scenario(['brush-opacity', 'Adjust brush opacity', 'core', 1], async (t) => {
    const { opacity } = (await state()).brush;
    await t.callPenMenu();
    await t.dragBy('Opacity slider', 'drag', part('opacity').getByRole('slider'), -40, 0);
    await expect.poll(async () => (await state()).brush.opacity).not.toBe(opacity);
  });
  await scenario(['pick-color', 'Pick a new color', 'core', 1], async (t) => {
    const { color } = (await state()).brush;
    await t.callPenMenu();
    await t.click('Color', 'menu', button('color'));
    await t.clickAt('Color wheel', 'tap', part('color-disc'), { x: 0.78, y: 0.32 });
    await expect.poll(async () => (await state()).brush.color).not.toBe(color);
  });
  await scenario(['switch-brush', 'Switch brush preset', 'core', 2], async (t) => {
    const { id } = (await state()).brush;
    await t.callPenMenu();
    await t.click('Brushes', 'menu', button('brushes'));
    await t.click('Choose preset', 'tap', page.locator('[role="listbox"] [role="option"][aria-selected="false"]').first());
    await expect.poll(async () => (await state()).brush.id).not.toBe(id);
  });
  await scenario(['brush-settings', 'Open Brush Studio', 'core', 1], async (t) => {
    await t.callPenMenu();
    await t.click('Brush settings', 'menu', button('brush-settings'));
    await expect(page.getByRole('dialog', { name: 'Brush studio' })).toBeVisible();
  });
  await scenario(['new-layer', 'Create a new layer', 'layers', 1], async (t) => {
    const before = (await state()).layers.length;
    await t.callPenMenu();
    await t.click('New layer', 'tap', button('new-layer'));
    await expect.poll(async () => (await state()).layers.length).toBe(before + 1);
    await page.keyboard.press('ControlOrMeta+z');
  });
  await scenario(['add-mask', 'Add a layer mask', 'layers', 2], async (t) => {
    const { layers, activeId } = await state();
    const { name } = layers.find(({ id }) => id === activeId)!;
    await t.callPenMenu();
    await t.click('Layers', 'menu', button('layers'));
    await t.click('Layer properties', 'menu', page.getByRole('button', { name: `Layer properties for ${name}`, exact: true }));
    await t.click('Add mask', 'tap', page.getByRole('button', { name: 'Add mask', exact: true }));
    await expect.poll(async () => (await state()).activeTarget).toBe('mask');
    await page.keyboard.press('ControlOrMeta+z');
  });
  await scenario(['delete-selection', 'Select area & delete pixels', 'selection', 2], async (t) => {
    await t.callPenMenu();
    await t.click('Lasso', 'tap', button('lasso'));
    await t.canvasGesture(square(origin, 40));
    await t.click('Delete', 'tap', page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: /^(Delete|Clear)/ }).first());
    await settled();
    await page.keyboard.press('ControlOrMeta+z');
  });
  await scenario(['transform-selection', 'Select area & transform', 'selection', 2], async (t) => {
    await t.callPenMenu();
    await t.click('Lasso', 'tap', button('lasso'));
    await t.canvasGesture(square(origin, 40));
    await t.click('Transform selection', 'tap', page.getByRole('button', { name: 'Transform selection' }));
    await t.canvasGesture([origin, { x: origin.x + 30, y: origin.y - 20 }]);
    await t.click('Apply transform', 'tap', page.getByRole('button', { name: 'Done', exact: true }));
    await settled();
  });
  await scenario(['erase-same-brush', 'Erase with the SAME brush', 'workflow', 1], async (t) => {
    await t.hold('Hold the edge button', page.getByRole('button', { name: 'Pen menu' }), async () => {
      await t.canvasGesture(stroke(origin.y));
      await settled();
    });
  });
  await scenario(['erase-other-brush', 'Erase with a different brush', 'workflow', 2], async (t) => {
    await t.callPenMenu();
    await t.click('Eraser', 'tap', button('eraser'));
    await t.canvasGesture(stroke(origin.y + 20));
    await settled();
    await t.callPenMenu();
    await t.click('Back to brush', 'tap', button('eraser'));
  });
  await scenario(['smoothing-temp-slider', 'Smooth one line, off the board', 'workflow', 2], async (t) => {
    await t.callPenMenu();
    await t.dragBy('Tune Smoothing slider', 'drag', part('smoothing'), 40, 0);
    // The menu lies over the very place the stroke goes to.
    await t.leavePenMenu(menu);
    await expect(menu).toHaveCount(0);
    await t.canvasGesture(stroke(origin.y - 20));
    await settled();
    await expect(menu).toHaveCount(0);
  });
  await scenario(['try-10-brushes', 'Try 10 brushes & pick favorites', 'workflow', 12], async (t) => {
    await t.callPenMenu();
    await t.click('Brushes', 'menu', button('brushes'));
    await t.click('Keep open', 'tap', page.getByRole('button', { name: 'Keep open', exact: true }));
    const options = page.getByRole('listbox').getByRole('option');
    const count = await options.count();
    for (let index = 0; index < 10; index += 1) {
      const option = options.nth(index % count);
      await option.scrollIntoViewIfNeeded();
      await t.click(`Pick brush #${index + 1}`, 'tap', option);
      if (index === 2) {
        await t.click('Favorite', 'tap', page.getByRole('button', { name: 'Favorite', exact: true }));
      }

      await t.canvasGesture(stroke(origin.y - 60 + index * 12));
      await settled();
    }

    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.evaluate(() => window.__paintDebug!.dispatch('brush.usePreset', { id: 'builtin:soft-round' }));
  });
  // On the tablet the screenshot comes from the share sheet and goes back to it.
  await scenario(['annotate-image', 'Annotate: place image, red lines, export', 'workflow', 4], async (t) => {
    const before = (await state()).layers.length;
    const bar = page.getByRole('toolbar', { name: 'Picture' });
    await shareWithPaint(page, 'Screenshot.png', createSampleImagePng(280, 180));
    await expect(bar).toBeVisible();
    await expect.poll(async () => (await state()).layers.length).toBe(before + 2);
    await settled();

    await t.callPenMenu();
    await t.click('Color', 'menu', button('color'));
    await t.clickAt('Pick red', 'tap', part('color-disc'), { x: 0.92, y: 0.5 });
    await t.leavePenMenu(menu);
    await expect(menu).toHaveCount(0);
    await t.canvasGesture(stroke(origin.y - 30));
    await settled();
    await t.click('Share picture', 'tap', bar.getByRole('button', { name: 'Share picture' }));
    await expect.poll(async () => (await sharedByPaint(page)).length).toBe(1);
    await bar.getByRole('button', { name: 'Close picture' }).click();
  });

  expect(results).toHaveLength(zenScenarioCount);
  return results;
}

function square({ x, y }: UxPoint, radius: number): UxPoint[] {
  return [
    { x: x - radius, y: y - radius },
    { x: x + radius, y: y - radius },
    { x: x + radius, y: y + radius },
    { x: x - radius, y: y + radius },
    { x: x - radius, y: y - radius }
  ];
}
