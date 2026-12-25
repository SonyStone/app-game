import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures';
import { UxScenarioTracer, type UxScenarioResult } from './uxProfiler';

/**
 * Loops of a kitbash and overpaint landscape process, after a published breakdown by the artist Tohad (Sylvain
 * Sarrailh): a faded sketch, elements lifted off an asset sheet, clipped shade layers, haze between planes, and textures
 * warped in a blend mode. The artist repeats each of them 5–20 times per picture, so one extra step costs more here
 * than in a single command. Runs on a page of its own whose active layer already holds a stroke at `origin`. In `zen`
 * the page is in Zen mode, and a part comes with a call of the pen menu to `origin`, or with a step back from its folder.
 */
export async function runKitbashScenarios(
  page: Page,
  workspace: 'photoshop' | 'procreate' | 'zen',
  origin: { x: number; y: number }
): Promise<UxScenarioResult[]> {
  const results: UxScenarioResult[] = [];
  const prefix = { photoshop: 'ps', procreate: 'pc', zen: 'pen' }[workspace];
  const part = (suffix: string) => page.locator(`[data-part="${prefix}-${suffix}"]`);
  const scenario = (id: string, title: string, par: number, missingCapabilities: string[] = []) =>
    new UxScenarioTracer(page, { id, title, category: 'process', workspace, par, origin, missingCapabilities });
  /** Presses a part of the board, or of the pen menu, which it calls unless it is open. */
  const press = async (t: UxScenarioTracer, label: string, kind: 'tap' | 'menu', id: string) => {
    const button = part(id).getByRole('button').first();
    if (workspace === 'zen' && (await part(id).count()) === 0) {
      await t.strokePenMenu(label, kind === 'menu' ? 'menu' : 'drag', button);
    } else {
      await t.click(label, kind, button);
    }
  };
  const transform = (t: UxScenarioTracer) => press(t, 'Transform', 'tap', workspace === 'photoshop' ? 'move' : 'transform');
  /** Paints from the work point, where Zen mode's menu may still lie: the pen leaves it first. */
  const paint = async (t: UxScenarioTracer, y: number) => {
    const menu = page.locator('[data-pen-menu]');
    if ((await menu.count()) > 0) {
      await t.leavePenMenu(menu);
      await expect(menu).toHaveCount(0);
    }

    await t.canvasGesture(stroke(y));
    await settled();
  };
  const layers = () =>
    page.evaluate(() => {
      const { activeId, layers } = window.__paintDebug!.getState();
      return { activeId, nodes: layers.map(({ id, name, blend, opacity }) => ({ id, name, blend, opacity })) };
    });
  const activeLayer = async () => {
    const { activeId, nodes } = await layers();
    return nodes.find((node) => node.id === activeId)!;
  };
  /** Presses `target` among the layers, in the stroke that opens them where the workspace keeps them behind a button. */
  const inLayers = async (t: UxScenarioTracer, label: string, target: Locator) => {
    if (workspace === 'procreate' && (await page.locator('[data-owned]').count()) === 0) {
      await t.strokeOpener(label, part('layers'), target);
    } else {
      await t.click(label, 'tap', target);
    }
  };
  const fade = async (t: UxScenarioTracer) => {
    if (workspace === 'zen') {
      await t.slidePenMenu('Layer opacity', part('layer-opacity'), -30);
    } else if (workspace === 'procreate' && (await page.locator('[data-owned]').count()) === 0) {
      await t.strokeOpener('Layer opacity', part('layers'), part('layers-opacity'), { dx: -30 });
    } else {
      await t.dragBy('Layer opacity', 'drag', part(workspace === 'procreate' ? 'layers-opacity' : 'layer-opacity'), -30, 0);
    }
  };
  const chooseBlend = async (t: UxScenarioTracer, mode: string) => {
    if (workspace === 'zen') {
      await press(t, 'Blend modes', 'menu', 'blend');
    } else if (workspace === 'procreate') {
      await t.strokeOpener('Blend modes', part('layers'), part('layers-blend').getByRole('button').first());
    } else {
      await t.click('Blend modes', 'menu', part('blend').getByRole('button').first());
    }


    await t.click(mode, 'tap', page.getByRole('option', { name: mode }));
  };
  /** Adds a layer where the button is at hand: over the layers, or in the pen menu. */
  const newLayer = async (t: UxScenarioTracer) => {
    if (workspace === 'zen') {
      await press(t, 'New layer', 'tap', 'new-layer');
    } else {
      await inLayers(t, 'New layer', page.getByRole('button', { name: 'New layer', exact: true }));
    }
  };
  const settled = () => page.evaluate(() => window.__paintDebug!.waitSettled());
  const stroke = (y: number) => [
    { x: origin.x - 60, y },
    { x: origin.x + 60, y }
  ];
  /** Leaves popovers and tools as the next loop finds them: the brush, nothing open and nothing selected. */
  const rest = async () => {
    for (let open = 0; open < 3; open += 1) {
      await page.keyboard.press('Escape');
    }
    await page.evaluate(() => window.__paintDebug!.dispatch('selection.deselect', undefined));
    await page.keyboard.press('b');
    await settled();
    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().tool)).toBe('brush');
    await expect(page.locator('[data-owned], [data-pen-menu]')).toHaveCount(0);
  };

  // Fade the sketch and paint over it.
  {
    const t = scenario('sketch-underlay', 'Fade the sketch, paint above it', 3);
    await fade(t);
    await expect.poll(async () => (await activeLayer()).opacity).toBeLessThan(1);
    await newLayer(t);
    await expect.poll(async () => (await layers()).nodes.length).toBe(2);
    await paint(t, origin.y);
    results.push(t.finish());
    await rest();
  }

  // Shade a plane inside its silhouette.
  {
    const t = scenario('shade-plane', 'Shade a plane: clip + Multiply', 2);
    if (workspace === 'zen') {
      await press(t, 'New shade layer', 'tap', 'shade');
    } else {
      await inLayers(t, 'New shade layer', page.getByRole('button', { name: 'New shade layer' }));
    }

    await expect.poll(async () => (await layers()).nodes.length).toBe(3);
    await expect.poll(async () => (await activeLayer()).blend).toBe('multiply');
    await paint(t, origin.y + 4);
    results.push(t.finish());
    await rest();
  }

  // Lift an element off the sheet, leaving the sheet whole, and put it in the scene.
  {
    const count = (await layers()).nodes.length;
    const t = scenario('lift-asset', 'Lift an asset off the sheet & place it', 4);
    await press(t, 'Lasso', 'tap', 'lasso');
    await t.canvasGesture(square(origin, 45));
    await t.click('Copy to new layer', 'tap', page.getByRole('button', { name: 'Copy to new layer' }));
    await expect.poll(async () => (await layers()).nodes.length).toBe(count + 1);
    await settled();
    await t.click('Transform', 'tap', page.getByRole('button', { name: 'Transform selection' }));
    await placeTransform(page, t, origin);
    await settled();
    results.push(t.finish());
    await rest();
  }

  // Repeat an element mirrored elsewhere.
  {
    const count = (await layers()).nodes.length;
    const t = scenario('repeat-asset', 'Duplicate, flip & move an element', 4);
    await transform(t);
    const bar = page.getByRole('toolbar', { name: 'Transform actions' });
    await t.click('Stamp a copy', 'tap', bar.getByRole('button', { name: 'Stamp a copy' }));
    await t.click('Flip', 'tap', bar.getByRole('button', { name: 'Flip horizontal' }));
    await placeTransform(page, t, origin);
    await settled();
    await expect.poll(async () => (await layers()).nodes.length).toBe(count + 1);
    results.push(t.finish());
    await rest();
  }

  // Put haze between two planes.
  {
    const { nodes } = await layers();
    const below = nodes[0]!;
    const t = scenario('haze-between', 'Paint haze between two planes', 4);
    if (workspace === 'zen') {
      // Over the end of the plane's own stroke, which nothing above it covers.
      const plane = { x: origin.x + 62, y: origin.y + 26 };
      await t.strokePenMenu('Layer here', 'drag', part('layer-here').getByRole('button'), plane);
    } else {
      await inLayers(t, 'Plane below', page.getByRole('button', { name: `Select layer ${below.name}`, exact: true }));
    }

    await expect.poll(async () => (await layers()).activeId).toBe(below.id);
    await newLayer(t);
    await expect.poll(async () => (await layers()).nodes.length).toBe(nodes.length + 1);
    await paint(t, origin.y - 6);
    await fade(t);
    await expect.poll(async () => (await activeLayer()).opacity).toBeLessThan(1);
    results.push(t.finish());
    await rest();
  }

  // Bend a texture over a form while it shows in its blend mode.
  {
    const t = scenario('warp-overlay', 'Warp a texture in Overlay', 5);
    await chooseBlend(t, 'Overlay');
    await expect.poll(async () => (await activeLayer()).blend).toBe('overlay');
    await transform(t);
    const bar = page.getByRole('toolbar', { name: 'Transform actions' });
    await t.click('Warp', 'tap', bar.getByRole('button', { name: 'Warp', exact: true }));
    await placeTransform(page, t, origin);
    await settled();
    results.push(t.finish());
    await rest();
  }

  // Fit an element into the scene's light.
  {
    const t = scenario('recolor-element', 'Recolor an element, undoably', 3);
    if (workspace === 'zen') {
      await press(t, 'Adjust layer', 'menu', 'adjust');
    } else if (workspace === 'procreate') {
      await t.strokeOpener('Adjust layer', part('layers'), part('layers-adjust').getByRole('button'));
    } else {
      await t.click('Adjust layer', 'menu', part('adjust').getByRole('button'));
    }

    const popup = page.getByRole('group', { name: 'Adjust layer' });
    await t.click('Hue/Saturation', 'tap', popup.getByRole('button', { name: 'Hue/Saturation' }));
    await t.dragBy('Hue', 'drag', popup.getByRole('slider', { name: 'Hue' }), 40, 0);
    await settled();
    await expect.poll(async () => (await activeLayer()).name).toBe('Hue/Saturation');
    results.push(t.finish());
    await rest();
  }

  return results;
}

/** Drags the open transform a little and applies it by a tap beside the box. */
async function placeTransform(page: Page, t: UxScenarioTracer, origin: { x: number; y: number }) {
  const done = page.getByRole('toolbar', { name: 'Transform actions' }).getByRole('button', { name: 'Done', exact: true });
  await expect(done).toBeVisible();
  await t.canvasGesture([origin, { x: origin.x + 30, y: origin.y - 20 }]);
  const beside = { x: origin.x - 160, y: origin.y - 20 };
  await t.canvasGesture([beside, beside]);
  await expect(done).toBeHidden();
}

/** A closed square lasso around `center`. */
function square(center: { x: number; y: number }, radius: number) {
  return [
    { x: center.x - radius, y: center.y - radius },
    { x: center.x + radius, y: center.y - radius },
    { x: center.x + radius, y: center.y + radius },
    { x: center.x - radius, y: center.y + radius },
    { x: center.x - radius, y: center.y - radius }
  ];
}
