import type { Page } from '@playwright/test';
import { expect } from './fixtures';
import { UxScenarioTracer, type UxPoint, type UxScenarioResult } from './uxProfiler';

/**
 * Loops of three other crafts than a kitbash: line art with flats under it, painting all at once with a few brushes and
 * colors taken off the canvas, and work inside folders and masks. Runs on a page of its own whose active layer holds a
 * stroke at `origin`; in `zen` the page is in Zen mode, and a part comes with a call of the pen menu.
 */
export async function runCraftScenarios(
  page: Page,
  workspace: 'photoshop' | 'procreate' | 'zen',
  origin: UxPoint
): Promise<UxScenarioResult[]> {
  const results: UxScenarioResult[] = [];
  const prefix = { photoshop: 'ps', procreate: 'pc', zen: 'pen' }[workspace];
  const part = (id: string) => page.locator(`[data-part="${prefix}-${id}"]`);
  const menu = page.locator('[data-pen-menu]');
  const state = () => page.evaluate(() => window.__paintDebug!.getState());
  const settled = () => page.evaluate(() => window.__paintDebug!.waitSettled());
  const dispatch = (id: string, params?: unknown) =>
    page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
  /** How many pixels around the work point are painted at all. */
  const coverage = () =>
    page.evaluate(async ({ x, y }) => {
      const { data } = await window.__paintDebug!.readComposedPixels({ x: x - 200, y: y - 200, width: 400, height: 400 });
      const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
      return bytes.filter((value, index) => index % 4 === 3 && value > 8).length;
    }, origin);
  const activeLayer = async () => {
    const { activeId, layers } = await state();
    return layers.find(({ id }) => id === activeId)!;
  };
  /** Presses a part of the board, or of the pen menu, which it calls unless it is open. */
  const press = async (t: UxScenarioTracer, label: string, kind: 'tap' | 'menu', id: string) => {
    const button = part(id).getByRole('button').first();
    if (workspace === 'zen' && (await part(id).count()) === 0) {
      await t.strokePenMenu(label, kind === 'menu' ? 'menu' : 'drag', button);
    } else {
      await t.click(label, kind, button);
    }
  };
  /** Presses a part of the pen menu, which every workspace has under the side button. */
  const pressMenu = async (t: UxScenarioTracer, label: string, id: string) => {
    const button = menu.locator(`[data-part="pen-${id}"]`).getByRole('button').first();
    if ((await menu.count()) > 0) {
      // From a folder of the menu the same press goes back to it.
      if ((await button.count()) === 0) {
        await t.callPenMenu();
      }

      await t.click(label, 'tap', button);
    } else {
      await t.strokePenMenu(label, 'drag', button);
    }
  };
  /** Draws with the pen, which leaves an open menu first. */
  const draw = async (t: UxScenarioTracer, points: UxPoint[]) => {
    if ((await menu.count()) > 0) {
      await t.leavePenMenu(menu);
      await expect(menu).toHaveCount(0);
    }

    await t.canvasGesture(points);
    await settled();
  };
  /** A stroke that is not part of the scenario measured. */
  const stroke = async (points: UxPoint[]) => {
    await page.mouse.move(points[0]!.x, points[0]!.y);
    await page.mouse.down();
    for (const { x, y } of points.slice(1)) {
      await page.mouse.move(x, y, { steps: 4 });
    }

    await page.mouse.up();
    await settled();
  };
  const line = (y: number) => [
    { x: origin.x - 60, y },
    { x: origin.x + 60, y }
  ];
  /** Opens the layers where the workspace keeps them behind a button. */
  const openLayers = async (t: UxScenarioTracer) => {
    if (workspace !== 'photoshop' && (await page.locator('[data-owned]').count()) === 0) {
      await press(t, 'Layers', 'menu', 'layers');
    }
  };
  /** A layer's row in the open tree. */
  const row = (name: string) => page.locator('[data-layer-tile]').filter({ hasText: name }).last();
  const openProperties = async (t: UxScenarioTracer) => {
    await openLayers(t);
    const { name } = await activeLayer();
    await t.click('Layer properties', 'menu', page.getByRole('button', { name: `Layer properties for ${name}`, exact: true }));
    return page.getByRole('dialog', { name: `Layer properties: ${name}` });
  };
  /** Takes another color on the wheel, which Procreate-like and the pen menu keep behind the swatch. */
  const pickColor = async (t: UxScenarioTracer, at: UxPoint) => {
    const { color } = (await state()).brush;
    if (workspace === 'procreate') {
      await t.strokeOpener('Color wheel', part('color'), part('color-disc'), { at });
    } else {
      if (workspace === 'zen') {
        await press(t, 'Color', 'menu', 'color');
      }

      await t.clickAt('Color wheel', 'tap', part(workspace === 'photoshop' ? 'picker' : 'color-disc'), at);
    }

    await expect.poll(async () => (await state()).brush.color).not.toBe(color);
  };
  const scenario = async (
    [id, title, category, par]: [string, string, UxScenarioResult['category'], number],
    run: (t: UxScenarioTracer) => Promise<void>
  ) => {
    const t = new UxScenarioTracer(page, { id, title, category, workspace, par, origin });
    await run(t);
    results.push(t.finish());
    for (let open = 0; open < 3; open += 1) {
      await page.keyboard.press('Escape');
    }

    await dispatch('selection.deselect');
    await dispatch('brush.usePreset', { id: 'builtin:soft-round' });
    await page.keyboard.press('b');
    await settled();
    await expect(page.locator('[data-owned], [data-pen-menu]')).toHaveCount(0);
  };

  // Line art: recolor the ink where it lies, then lay a flat color under a closed shape.
  await scenario(['recolor-line', 'Recolor the ink in place', 'process', 2], async (t) => {
    if (workspace === 'photoshop') {
      await t.key('Lock transparency', '/');
    } else {
      await pressMenu(t, 'Lock transparency', 'lock');
    }

    await pickColor(t, { x: 0.78, y: 0.32 });
    const alpha = await coverage();
    await draw(t, [
      { x: origin.x, y: origin.y },
      { x: origin.x, y: origin.y + 60 }
    ]);
    expect(await coverage()).toBe(alpha);
  });
  await dispatch('layer.toggleAlphaLock');

  await dispatch('layer.add');
  await page.evaluate(
    ({ x, y }) =>
      window.__paintDebug!.synthStroke({
        coordinates: 'viewport',
        points: [
          [-70, -70], [70, -70], [70, 70], [-70, 70], [-70, -72]
        ].map(([dx, dy], index) => ({ x: x + dx!, y: y + 150 + dy!, time: index * 60, pressure: 0.9 }))
      }),
    origin
  );
  await settled();
  await scenario(['flat-shape', 'Lay a flat color under the ink', 'process', 4], async (t) => {
    const ink = await activeLayer();
    await openLayers(t);
    await t.click('New layer', 'tap', page.getByRole('button', { name: 'New layer', exact: true }));
    await settled();
    const flat = await activeLayer();
    const box = (await row(ink.name).boundingBox())!;
    await t.dragTo('Move it under the ink', 'drag', row(flat.name), {
      x: box.x + box.width / 2,
      y: box.y + box.height - 4
    });
    await settled();
    const painted = await coverage();
    if (workspace === 'photoshop') {
      await press(t, 'Fill', 'tap', 'fill');
    } else {
      await pressMenu(t, 'Fill', 'fill');
    }

    // Inside the ink: the fill stops at the lines of the layer above.
    const inside = { x: origin.x, y: origin.y + 130 };
    await t.canvasGesture([inside, inside]);
    await settled();
    expect(await coverage()).toBeGreaterThan(painted + 1000);
    const { layers } = await state();
    expect(layers.findIndex(({ id }) => id === flat.id)).toBeLessThan(layers.findIndex(({ id }) => id === ink.id));
  });

  // Painting all at once: colors off the canvas, a few brushes in turn, the picture flipped to check it.
  await scenario(['canvas-color', 'Take a color off the canvas', 'process', 1], async (t) => {
    await dispatch('color.set', { color: '#d04020' });
    const { color } = (await state()).brush;
    if (workspace === 'photoshop') {
      await t.holdKey('Hold Alt', 'Alt', async () => {
        await t.canvasGesture([origin, { x: origin.x + 2, y: origin.y }]);
        await settled();
      });
    } else {
      await pressMenu(t, 'Color here', 'color-here');
    }

    await expect.poll(async () => (await state()).brush.color).not.toBe(color);
  });

  await scenario(['flip-check', 'Flip the view to check, and back', 'process', 2], async (t) => {
    for (const mirrored of [true, false]) {
      if (workspace === 'photoshop') {
        await t.key('Flip view', 'm');
      } else {
        await pressMenu(t, 'Flip view', 'flip');
      }

      await expect.poll(async () => (await state()).camera.mirrored).toBe(mirrored);
      await expect(menu).toHaveCount(0);
    }
  });

  await scenario(['brush-round', 'Go round three brushes', 'process', 3], async (t) => {
    const round = [
      ['builtin:airbrush', 'Airbrush'],
      ['builtin:hard-ink', 'Hard ink'],
      ['builtin:soft-round', 'Soft round']
    ] as const;
    // Three brushes in use lately, as in the middle of a painting.
    for (const [id] of round) {
      await dispatch('brush.usePreset', { id });
      await settled();
    }

    for (const [index, [id, name]] of round.entries()) {
      // The third brush is always the one used longest ago.
      await pressMenu(t, name, 'brush-before');
      await expect.poll(async () => (await state()).brush.id).toBe(id);
      await draw(t, line(origin.y - 100 - index * 24));
    }
  });

  // Folders and masks: hide a part behind a mask and paint on, and fade two layers as one.
  await scenario(['mask-and-back', 'Mask a part away, paint on', 'process', 2], async (t) => {
    const painted = await coverage();
    if (workspace === 'photoshop') {
      const properties = await openProperties(t);
      await t.click('Add mask', 'tap', properties.getByRole('button', { name: 'Add mask', exact: true }));
    } else {
      await pressMenu(t, 'Add mask', 'mask');
    }

    await expect.poll(async () => (await state()).activeTarget).toBe('mask');
    await draw(t, line(origin.y - 100));
    // The first stroke on a new mask hides.
    expect(await coverage()).toBeLessThan(painted);
    if (workspace === 'photoshop') {
      await t.click('Back to the pixels', 'tap', page.getByRole('button', { name: 'Exit mask mode' }));
    } else {
      await pressMenu(t, 'Back to the pixels', 'mask');
    }

    await expect.poll(async () => (await state()).activeTarget).not.toBe('mask');
  });

  await scenario(['fade-together', 'Fade two layers as one', 'process', 4], async (t) => {
    await openLayers(t);
    const { layers } = await state();
    for (const { name } of layers.slice(0, 2)) {
      await t.dragBy(`Mark ${name}`, 'drag', row(name), 50, 0);
    }

    await t.click('Group', 'tap', page.getByRole('toolbar', { name: 'Selected layers' }).getByRole('button', { name: 'Group' }));
    await settled();
    await t.dragBy('Folder opacity', 'drag', part(workspace === 'photoshop' ? 'layer-opacity' : 'layers-opacity'), -30, 0);
    await settled();
    const { kind, opacity } = await activeLayer();
    expect(kind).toBe('group');
    expect(opacity).toBeLessThan(1);
  });

  // What any painting does all day: two colors in turn, the view turned under a stroke, a layer deep in the stack.
  // The folder of the last loop takes no paint.
  await dispatch('layer.add');
  await settled();
  await scenario(['two-colors', 'Paint with two colors in turn', 'process', 3], async (t) => {
    const colors = ['#c04030', '#3060b0'];
    for (const [index, color] of colors.entries()) {
      await dispatch('color.set', { color });
      await stroke(line(origin.y - 180 - index * 20));
    }

    for (const [index, color] of [colors[0]!, colors[1]!, colors[0]!].entries()) {
      if (workspace === 'photoshop') {
        await t.key('Last color', 'Shift+X');
      } else {
        await pressMenu(t, 'Last color', 'last-color');
      }

      await expect.poll(async () => (await state()).brush.color).toBe(color);
      await draw(t, line(origin.y - 140 - index * 10));
    }
  });

  await scenario(['turn-view', 'Turn the view for a stroke, and back', 'process', 2], async (t) => {
    const beside = { x: origin.x, y: origin.y + 120 };
    const { angle } = (await state()).camera;
    expect(angle).toBe(0);
    await t.twist('Turn the view', 32, beside);
    await settled();
    expect((await state()).camera.angle).toBeGreaterThan(0.4);
    await draw(t, line(origin.y - 160));
    // A hand brings it back about where it was, not exactly.
    await t.twist('Turn it back', -30, beside);
    await settled();
    expect((await state()).camera.angle).toBe(0);
    await dispatch('camera.reset');
  });

  await scenario(['deep-layer', 'Find a layer in a stack of 18, and back', 'layers', 4], async (t) => {
    while ((await state()).layers.length < 18) {
      await dispatch('layer.add');
    }

    await settled();
    const { layers } = await state();
    const names = layers.map(({ name }) => name);
    const top = names.at(-1)!;
    const deep = names[1]!;
    await dispatch('layer.select', { id: layers.at(-1)!.id });
    for (const name of [deep, top]) {
      await openLayers(t);
      const tile = page.locator('[data-layer-tile]').filter({ has: page.getByRole('button', { name: `Select layer ${name}`, exact: true }) });
      await t.scrollTo('Scroll the layers', page.getByRole('list', { name: 'Layers' }).last(), tile);
      await t.click(name, 'tap', tile.getByRole('button', { name: `Select layer ${name}`, exact: true }));
      await expect.poll(async () => (await activeLayer()).name).toBe(name);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
    }
  });

  return results;
}

/** How many scenarios {@link runCraftScenarios} measures in each workspace. */
export const craftScenarioCount = { photoshop: 10, procreate: 10, zen: 10 } as const;
