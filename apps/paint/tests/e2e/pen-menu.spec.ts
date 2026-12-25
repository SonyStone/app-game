import { expect, test } from './support/fixtures';

const at = { x: 560, y: 360 };

test('the pen menu comes to the pointer, keeps for adjustments, ends with a choice, and lets the drawing through', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const menu = page.locator('[data-pen-menu]');
  const state = () => page.evaluate(() => window.__paintDebug!.getState());

  await page.mouse.move(at.x, at.y);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(menu).toBeVisible();
  // The pen stands in the gap: nothing of the menu lies under it.
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, at)).toBe('CANVAS');

  await menu.getByRole('button', { name: 'Eraser', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect.poll(async () => (await state()).tool).toBe('eraser');
  await page.keyboard.press('b');

  // A stroke through the open menu's gap closes it and paints.
  await page.keyboard.press('q');
  await expect(menu).toBeVisible();
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 80, at.y + 30, { steps: 6 });
  await page.mouse.up();
  await expect(menu).toHaveCount(0);
  await expect.poll(async () => (await state()).canUndo).toBe(true);

  // The pen that leaves the menu puts it away; a slip past its edge does not.
  await page.keyboard.press('q');
  const box = (await menu.boundingBox())!;
  await page.mouse.move(box.x + box.width - 10, box.y + 60);
  await page.mouse.move(box.x + box.width + 20, box.y + 60);
  await expect(menu).toBeVisible();
  await page.mouse.move(box.x + box.width + 80, box.y + 60);
  await expect(menu).toHaveCount(0);

  // Undo leaves the menu for the next one.
  await page.keyboard.press('q');
  await menu.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(menu).toBeVisible();
  await expect.poll(async () => (await state()).canUndo).toBe(false);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('a drag with the right button chooses in one stroke', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ button: 'right' });
  const eraser = (await page.locator('[data-pen-menu] [data-part="pen-eraser"]').boundingBox())!;
  await page.mouse.move(eraser.x + eraser.width / 2, eraser.y + eraser.height / 2, { steps: 5 });
  await expect(page.locator('[data-pointed]')).toHaveCount(1);
  await page.mouse.up({ button: 'right' });
  await expect(page.locator('[data-pen-menu]')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().tool)).toBe('eraser');
});

test('a drag with the right button slides a value, and gives it back when it goes elsewhere', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const menu = page.locator('[data-pen-menu]');
  const state = () => page.evaluate(() => window.__paintDebug!.getState());
  const call = async () => {
    await page.mouse.move(at.x, at.y);
    await page.mouse.down({ button: 'right' });
    await expect(menu).toBeVisible();
  };
  const middle = async (part: string) => {
    const box = (await menu.locator(`[data-part="pen-${part}"]`).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const { size, opacity } = (await state()).brush;

  await call();
  const track = await middle('size');
  await page.mouse.move(track.x, track.y, { steps: 6 });
  await page.mouse.move(track.x + 50, track.y + 4, { steps: 5 });
  await expect.poll(async () => (await state()).brush.size).toBeGreaterThan(size);
  await page.mouse.up({ button: 'right' });
  await expect(menu).toHaveCount(0);
  const chosen = (await state()).brush.size;
  expect(chosen).toBeGreaterThan(size);

  // Across the sliders to the last one: only that one moves, and leaving it for a tile puts it back.
  await call();
  const smoothing = await middle('smoothing');
  await page.mouse.move(smoothing.x - 30, smoothing.y, { steps: 12 });
  await page.mouse.move(smoothing.x + 20, smoothing.y, { steps: 5 });
  const eraser = await middle('eraser');
  await page.mouse.move(eraser.x, eraser.y, { steps: 10 });
  await page.mouse.up({ button: 'right' });
  await expect.poll(async () => (await state()).tool).toBe('eraser');
  await page.keyboard.press('b');
  await expect.poll(async () => (await state()).brush.size).toBe(chosen);
  expect((await state()).brush.opacity).toBe(opacity);

  // Escape puts the menu away with the value as it was, although the button is still held.
  await call();
  await page.mouse.move(track.x, track.y, { steps: 6 });
  await page.mouse.move(track.x - 50, track.y, { steps: 5 });
  await expect.poll(async () => (await state()).brush.size).toBeLessThan(chosen);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.mouse.up({ button: 'right' });
  await expect.poll(async () => (await state()).brush.size).toBe(chosen);

  // The layer's opacity is an edit of the drawing: one stroke, one step of undo.
  await page.mouse.move(400, 300);
  await page.mouse.down();
  await page.mouse.move(460, 320, { steps: 4 });
  await page.mouse.up();
  await call();
  const layer = await middle('layer-opacity');
  await page.mouse.move(layer.x + 20, layer.y, { steps: 6 });
  await page.mouse.move(layer.x - 40, layer.y, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  const layerOpacity = async () => (await state()).layers[0]!.opacity;
  await expect.poll(layerOpacity).toBeLessThan(1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(layerOpacity).toBe(1);
});

test('Zen mode hides the board, works from the pen menu, and gives the board back', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const board = page.locator('[data-panel]');
  const anchor = page.getByRole('button', { name: 'Pen menu', exact: true });

  await page.mouse.move(at.x, at.y);
  await page.keyboard.press('Tab');
  await expect(board).toHaveCount(0);
  await anchor.click();
  await expect(page.locator('[data-pen-menu]')).toBeVisible();

  // A slider moves without closing the menu, and the color opens beside it.
  const size = page.locator('[data-part="pen-size"]').getByRole('slider');
  const before = await size.getAttribute('aria-valuenow');
  const box = (await size.boundingBox())!;
  await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 1.5, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(size).not.toHaveAttribute('aria-valuenow', before!);
  await page.locator('[data-part="pen-color"]').getByRole('button').click();
  await expect(page.locator('[data-panel="pen-color-panel"]')).toBeVisible();

  // Escape cancels what is open and never brings the board back; Tab does.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(board).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-panel="ps-tools"]')).toBeVisible();
  await expect(anchor).toHaveCount(0);
});

test('Edit layout shows the pen menu as a plate whose parts can leave it but which stays', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('button', { name: 'Edit layout', exact: true }).click();
  const plate = page.locator('[data-panel="pen-menu"]');
  await expect(plate).toHaveCount(0);
  await page.getByRole('toolbar', { name: 'Edit layout' }).getByRole('button', { name: 'Pen menu' }).click();
  await expect(plate).toContainText('Pen menu');

  await plate.locator('[data-part="pen-file"]').click({ force: true });
  await page.getByRole('toolbar', { name: 'Edit layout' }).getByRole('button', { name: /Put away/ }).click();
  await expect(plate.locator('[data-part="pen-file"]')).toHaveCount(0);
  await page.getByRole('toolbar', { name: 'Edit layout' }).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(plate).toHaveCount(0);

  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(plate).toBeVisible();
  await expect(plate.locator('[data-part="pen-file"]')).toHaveCount(0);
});

test('Space held pans with the main button', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const camera = () => page.evaluate(() => JSON.stringify(window.__paintDebug!.getState().camera));
  const before = await camera();
  await page.mouse.move(at.x, at.y);
  await page.keyboard.down('Space');
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y + 40, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  expect(await camera()).not.toBe(before);
  expect(await page.evaluate(() => window.__paintDebug!.getState().canUndo)).toBe(false);
});

test('a brush chosen at the pen makes way for the stroke, unless the library is kept', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const brushes = page.getByRole('listbox');
  const choose = async (name: string) => {
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await page.locator('[data-pen-menu] [data-part="pen-brushes"]').getByRole('button').click();
    await brushes.getByRole('option', { name: new RegExp(`^${name}`) }).click();
  };

  await choose('Hard ink');
  await expect(brushes).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().brush.id)).toBe('builtin:hard-ink');

  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.locator('[data-pen-menu] [data-part="pen-brushes"]').getByRole('button').click();
  await page.getByRole('button', { name: 'Keep open', exact: true }).click();
  await brushes.getByRole('option', { name: /^Pencil/ }).click();
  await expect(brushes).toBeVisible();
});

test('Escape puts the menu away while the pen rests on a value whose name shows', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.locator('[data-part="pen-layer-opacity"]').hover();
  await expect(page.getByRole('status').filter({ hasText: 'Layer opacity' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-pen-menu]')).toHaveCount(0);
});

test('picks a layer by its paint: under the called menu press by press, and by a touch from the board', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const active = () =>
    page.evaluate(() => {
      const { activeId, layers } = window.__paintDebug!.getState();
      return layers.find(({ id }) => id === activeId)!.name;
    });
  const stroke = async (y: number) => {
    await page.mouse.move(at.x - 60, y);
    await page.mouse.down();
    await page.mouse.move(at.x + 60, y, { steps: 6 });
    await page.mouse.up();
    await page.evaluate(() => window.__paintDebug!.waitSettled());
  };
  const here = (name: string) => page.getByRole('button', { name: `Layer here: ${name}`, exact: true });

  // Layer 1 is painted at two heights, Layer 2 above it at one of them.
  await stroke(at.y);
  await stroke(at.y + 80);
  await page.evaluate(() => window.__paintDebug!.dispatch('layer.add', undefined));
  await stroke(at.y);
  await expect.poll(active).toBe('Layer 2');

  await page.keyboard.press('Tab');
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await here('Layer 1').click();
  await expect.poll(active).toBe('Layer 1');
  // The menu stays, and the next press goes round to the layer above.
  await here('Layer 2').click();
  await expect.poll(active).toBe('Layer 2');
  await page.keyboard.press('Escape');

  await page.mouse.click(at.x, at.y + 80, { button: 'right' });
  await here('Layer 1').click();
  await expect.poll(active).toBe('Layer 1');
  await page.keyboard.press('Escape');
  await page.mouse.click(at.x, at.y + 200, { button: 'right' });
  await expect(page.getByRole('button', { name: 'No layer here' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');

  // Armed, a touch of the canvas picks instead of painting; over empty canvas it waits for another.
  const pixels = () => page.evaluate(() => window.__paintDebug!.getLayerTileHashes());
  const before = await pixels();
  await page.evaluate(() => window.__paintDebug!.dispatch('layer.pick', undefined));
  await page.mouse.click(at.x, at.y + 200);
  await page.mouse.click(at.x, at.y);
  await expect.poll(active).toBe('Layer 2');
  await page.evaluate(() => window.__paintDebug!.waitSettled());
  expect(await pixels()).toEqual(before);

  // The pick is over: the next touch paints.
  await stroke(at.y + 200);
  expect(await pixels()).not.toEqual(before);
});

test('recolors the layer under the pen beside it, showing the drag on the drawing, as undo steps', async ({ paint }) => {
  await paint.goto();
  const { page } = paint;
  const pixels = () => page.evaluate(async () => (await window.__paintDebug!.readPresentedPixels()).data);
  await page.mouse.move(at.x - 60, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y, { steps: 6 });
  await page.mouse.up();
  await paint.waitSettled();
  await page.keyboard.press('Tab');
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.locator('[data-pen-menu]').getByRole('button', { name: 'Adjust layer' }).click();
  const popup = page.getByRole('group', { name: 'Adjust layer' });
  await popup.getByRole('button', { name: 'Hue/Saturation' }).click();

  // The place it was called for stays in view: the menu is gone, and the popup beside it.
  await expect(page.locator('[data-pen-menu]')).toHaveCount(0);
  const hue = popup.getByRole('slider', { name: 'Hue' });
  const box = (await hue.boundingBox())!;
  const popupBox = (await popup.boundingBox())!;
  expect(popupBox.x > at.x + 40 || popupBox.x + popupBox.width < at.x - 40).toBe(true);
  await paint.waitSettled();
  const plain = await pixels();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 6 });
  await expect.poll(pixels).not.toBe(plain);
  await page.mouse.up();
  await paint.waitSettled();
  await page.screenshot({ path: test.info().outputPath('adjust-at-pen.png') });

  // Undo takes back the drag, then the adjustment itself.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(pixels).toBe(plain);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().layers.length)).toBe(1);
});
