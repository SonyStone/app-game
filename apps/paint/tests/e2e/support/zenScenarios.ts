import type { Page } from '@playwright/test';
import { expect } from './fixtures';
import { UxScenarioTracer, type UxPoint, type UxScenarioResult } from './uxProfiler';

/** How many scenarios {@link runZenScenarios} measures. */
export const zenScenarioCount = 14;

/**
 * The audit's scenarios in Zen mode, where the pen menu is the only interface: each starts with the board hidden and
 * nothing open, and calls the menu to the work point. Ids and pars are those of the workspaces' scenarios, so that the
 * reports set them side by side. Runs on a page already in Zen mode whose active layer holds a stroke at `origin`.
 */
export async function runZenScenarios(
  page: Page,
  origin: UxPoint,
  clipboard: {
    copyPng: (page: Page, png: Buffer) => Promise<void>;
    clipboardImageWidth: (page: Page) => Promise<number>;
    createSampleImagePng: (width: number, height: number) => Buffer;
  }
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
    await t.callPenMenu();
    await t.click('Clear color', 'tap', button('clear'));
    await t.canvasGesture(stroke(origin.y));
    await settled();
    await t.callPenMenu();
    await t.click('Back to the color', 'tap', button('clear'));
  });
  await scenario(['erase-other-brush', 'Erase with a different brush', 'workflow', 2], async (t) => {
    await t.callPenMenu();
    await t.click('Eraser', 'tap', button('eraser'));
    await t.canvasGesture(stroke(origin.y + 20));
    await settled();
    await t.callPenMenu();
    await t.click('Back to brush', 'tap', button('eraser'));
  });
  await scenario(['smoothing-temp-slider', 'Temp smoothing slider: add, tune, remove', 'workflow', 3], async (t) => {
    await t.callPenMenu();
    await t.dragBy('Tune Smoothing slider', 'drag', part('smoothing'), 40, 0);
    // The menu lies over the very place the stroke goes to.
    await t.leavePenMenu(menu);
    await expect(menu).toHaveCount(0);
    await t.canvasGesture(stroke(origin.y - 20));
    await settled();
    await expect(menu).toHaveCount(0);
  });
  await scenario(['annotate-image', 'Annotate: place image, red lines, export', 'workflow', 4], async (t) => {
    const before = (await state()).layers.length;
    const file = async () => {
      await t.callPenMenu();
      await t.click('File', 'menu', button('file'));
    };

    await file();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 8000 }),
      t.click('Place image', 'tap', page.getByRole('menuitem', { name: /Place image/ }))
    ]);
    await chooser.setFiles({ name: 'shot.png', mimeType: 'image/png', buffer: clipboard.createSampleImagePng(280, 180) });
    await expect.poll(async () => (await state()).layers.length).toBe(before + 1);
    await settled();

    await t.callPenMenu();
    await t.click('Color', 'menu', button('color'));
    await t.clickAt('Pick red', 'tap', part('color-disc'), { x: 0.92, y: 0.5 });
    await t.leavePenMenu(menu);
    await expect(menu).toHaveCount(0);
    await t.canvasGesture(stroke(origin.y - 30));
    await settled();

    await clipboard.copyPng(page, clipboard.createSampleImagePng(1, 1));
    await file();
    await t.click('Copy picture', 'tap', page.getByRole('menuitem', { name: /Copy picture/ }));
    await expect.poll(() => clipboard.clipboardImageWidth(page)).toBeGreaterThan(1);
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
