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
  const activeLayer = async () => {
    const { activeId, layers } = await state();
    return layers.find(({ id }) => id === activeId)!;
  };
  /** Presses a part of the board, or of the pen menu, which it calls unless it is open. */
  const press = async (t: UxScenarioTracer, label: string, kind: 'tap' | 'menu', id: string) => {
    if (workspace === 'zen' && (await part(id).count()) === 0) {
      await t.callPenMenu();
    }

    await t.click(label, kind, part(id).getByRole('button').first());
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
    if (workspace !== 'photoshop') {
      await press(t, 'Color', 'menu', 'color');
    }

    await t.clickAt('Color wheel', 'tap', part(workspace === 'photoshop' ? 'picker' : 'color-disc'), at);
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
    const properties = await openProperties(t);
    const lock = properties.getByRole('button', { name: /Lock$/ });
    await t.click('Lock transparency', 'tap', lock);
    await expect(lock).toHaveAttribute('aria-pressed', 'true');
    await pickColor(t, { x: 0.78, y: 0.32 });
    await draw(t, line(origin.y));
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
  // Choices the tools remember, made once: the wand reads the ink on every layer.
  await dispatch('selection.configureWand', { source: 'all' });
  await scenario(['flat-shape', 'Lay a flat color under the ink', 'process', 4], async (t) => {
    const ink = await activeLayer();
    await press(t, 'Lasso', 'tap', 'lasso');
    await t.click('Selection tool', 'menu', page.getByRole('button', { name: 'Selection tool', exact: true }));
    await t.click('Magic wand', 'tap', page.getByRole('menuitemradio', { name: /Magic wand/ }));
    await t.canvasGesture([{ x: origin.x, y: origin.y + 150 }, { x: origin.x, y: origin.y + 150 }]);
    await settled();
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
    await t.click('Edit selected pixels', 'menu', page.getByRole('button', { name: 'Edit selected pixels' }));
    await t.click('Fill with the color', 'tap', page.getByRole('menuitem', { name: 'Fill selection' }));
    await settled();
    const { layers } = await state();
    expect(layers.findIndex(({ id }) => id === flat.id)).toBeLessThan(layers.findIndex(({ id }) => id === ink.id));
  });

  // Painting all at once: colors off the canvas, a few brushes in turn, the picture flipped to check it.
  if (workspace === 'photoshop') {
    await scenario(['canvas-color', 'Take a color off the canvas', 'process', 1], async (t) => {
      await t.holdKey('Hold Alt', 'Alt', async () => {
        await t.canvasGesture([origin, { x: origin.x + 2, y: origin.y }]);
        await settled();
      });
    });
  }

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
      await press(t, 'Brushes', 'menu', 'brushes');
      await t.click(name, 'tap', page.getByRole('option', { name: new RegExp(`^${name}`) }).first());
      await expect.poll(async () => (await state()).brush.id).toBe(id);
      if (workspace === 'zen' && (await page.getByRole('listbox').count()) > 0) {
        // The brushes lie over the very place they were called from.
        await t.key('Tap beside the brushes');
        await page.mouse.click(60, 660);
        await settled();
      }

      await draw(t, line(origin.y - 100 - index * 24));
    }
  });

  // Folders and masks: hide a part behind a mask and paint on, and fade two layers as one.
  await scenario(['mask-and-back', 'Mask a part away, paint on', 'process', 2], async (t) => {
    const properties = await openProperties(t);
    await t.click('Add mask', 'tap', properties.getByRole('button', { name: 'Add mask', exact: true }));
    await expect.poll(async () => (await state()).activeTarget).toBe('mask');
    await draw(t, line(origin.y));
    await openLayers(t);
    await t.click('Back to the pixels', 'tap', page.getByRole('button', { name: 'Exit mask mode' }));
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

  return results;
}

/** How many scenarios {@link runCraftScenarios} measures in each workspace. */
export const craftScenarioCount = { photoshop: 6, procreate: 5, zen: 5 } as const;
