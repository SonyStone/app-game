import type { Page } from '@playwright/test';
import { expect } from './fixtures';
import { UxScenarioTracer, type UxScenarioResult } from './uxProfiler';

/**
 * Loops of a kitbash and overpaint landscape process, after a published breakdown by the artist Tohad (Sylvain
 * Sarrailh): a faded sketch, elements lifted off an asset sheet, clipped shade layers, haze between planes, and textures
 * warped in a blend mode. The artist repeats each of them 5–20 times per picture, so one extra step costs more here
 * than in a single command. Runs on a page of its own whose active layer already holds a stroke at `origin`.
 */
export async function runKitbashScenarios(
  page: Page,
  workspace: 'photoshop' | 'procreate',
  origin: { x: number; y: number }
): Promise<UxScenarioResult[]> {
  const results: UxScenarioResult[] = [];
  const prefix = workspace === 'photoshop' ? 'ps' : 'pc';
  const part = (suffix: string) => page.locator(`[data-part="${prefix}-${suffix}"]`);
  const transformPart = part(workspace === 'photoshop' ? 'move' : 'transform').getByRole('button');
  const scenario = (id: string, title: string, par: number, missingCapabilities: string[] = []) =>
    new UxScenarioTracer(page, { id, title, category: 'process', workspace, par, origin, missingCapabilities });
  const layers = () =>
    page.evaluate(() => {
      const { activeId, layers } = window.__paintDebug!.getState();
      return { activeId, nodes: layers.map(({ id, name, blend, opacity }) => ({ id, name, blend, opacity })) };
    });
  const activeLayer = async () => {
    const { activeId, nodes } = await layers();
    return nodes.find((node) => node.id === activeId)!;
  };
  /** Opens the layers where the workspace keeps them behind a button. */
  const openLayers = async (t: UxScenarioTracer) => {
    if (workspace === 'procreate' && (await page.locator('[data-owned]').count()) === 0) {
      await t.click('Layers', 'menu', part('layers').getByRole('button'));
    }
  };
  const openProperties = async (t: UxScenarioTracer) => {
    await openLayers(t);
    const { name } = await activeLayer();
    await t.click('Layer properties', 'menu', page.getByRole('button', { name: `Layer properties for ${name}`, exact: true }));
    return page.getByRole('dialog', { name: `Layer properties: ${name}` });
  };
  const chooseBlend = async (t: UxScenarioTracer, mode: string) => {
    const properties = page.getByRole('dialog', { name: /^Layer properties/ });
    await t.click('Blend modes', 'menu', properties.getByRole('button', { name: 'Open blend modes' }));
    await t.click(mode, 'tap', properties.getByRole('option', { name: mode }));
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
  };

  // Fade the sketch and paint over it.
  {
    const t = scenario('sketch-underlay', 'Fade the sketch, paint above it', 3);
    const properties = await openProperties(t);
    await t.dragBy('Layer opacity', 'drag', properties.getByRole('slider', { name: 'Opacity' }), -40, 0);
    await expect.poll(async () => (await activeLayer()).opacity).toBeLessThan(1);
    await t.click('New layer', 'tap', page.getByRole('button', { name: 'New layer', exact: true }));
    await expect.poll(async () => (await layers()).nodes.length).toBe(2);
    await t.canvasGesture(stroke(origin.y));
    await settled();
    results.push(t.finish());
    await rest();
  }

  // Shade a plane inside its silhouette.
  {
    const t = scenario('shade-plane', 'Shade a plane: clip + Multiply', 2, ['No one-step clipped Multiply layer']);
    await openLayers(t);
    await t.click('New layer', 'tap', page.getByRole('button', { name: 'New layer', exact: true }));
    await expect.poll(async () => (await layers()).nodes.length).toBe(3);
    const properties = await openProperties(t);
    await t.click('Clip', 'tap', properties.getByRole('button', { name: 'Clip' }));
    await chooseBlend(t, 'Multiply');
    await expect.poll(async () => (await activeLayer()).blend).toBe('multiply');
    await t.canvasGesture(stroke(origin.y + 4));
    await settled();
    results.push(t.finish());
    await rest();
  }

  // Lift an element off the sheet, leaving the sheet whole, and put it in the scene.
  {
    const count = (await layers()).nodes.length;
    const t = scenario('lift-asset', 'Lift an asset off the sheet & place it', 4, ['No one-step copy to a new layer']);
    await t.click('Lasso', 'tap', part('lasso').getByRole('button'));
    await t.canvasGesture(square(origin, 45));
    await t.click('Edit selection', 'menu', page.getByRole('button', { name: 'Edit selected pixels' }));
    await t.click('Copy', 'tap', page.getByRole('menuitem', { name: /^Copy/ }));
    await settled();
    await openLayers(t);
    await t.click('New layer', 'tap', page.getByRole('button', { name: 'New layer', exact: true }));
    await expect.poll(async () => (await layers()).nodes.length).toBe(count + 1);
    await t.click('Edit selection (paste)', 'menu', page.getByRole('button', { name: 'Edit selected pixels' }));
    await t.click('Paste', 'tap', page.getByRole('menuitem', { name: /^Paste/ }));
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
    const properties = await openProperties(t);
    await t.click('Duplicate', 'tap', properties.getByRole('button', { name: 'Dup' }));
    await expect.poll(async () => (await layers()).nodes.length).toBe(count + 1);
    await settled();
    await t.click('Transform', 'tap', transformPart);
    const bar = page.getByRole('toolbar', { name: 'Transform actions' });
    await t.click('Flip', 'tap', bar.getByRole('button', { name: 'Flip horizontal' }));
    await placeTransform(page, t, origin);
    await settled();
    results.push(t.finish());
    await rest();
  }

  // Put haze between two planes.
  {
    const { nodes } = await layers();
    const below = nodes[0]!;
    const t = scenario('haze-between', 'Paint haze between two planes', 4);
    await openLayers(t);
    await t.click('Plane below', 'tap', page.getByRole('button', { name: `Select layer ${below.name}`, exact: true }));
    await expect.poll(async () => (await layers()).activeId).toBe(below.id);
    await t.click('New layer', 'tap', page.getByRole('button', { name: 'New layer', exact: true }));
    await expect.poll(async () => (await layers()).nodes.length).toBe(nodes.length + 1);
    await t.canvasGesture(stroke(origin.y - 6));
    await settled();
    const properties = await openProperties(t);
    await t.dragBy('Layer opacity', 'drag', properties.getByRole('slider', { name: 'Opacity' }), -40, 0);
    await expect.poll(async () => (await activeLayer()).opacity).toBeLessThan(1);
    results.push(t.finish());
    await rest();
  }

  // Bend a texture over a form while it shows in its blend mode.
  {
    const t = scenario('warp-overlay', 'Warp a texture in Overlay', 5);
    await openProperties(t);
    await chooseBlend(t, 'Overlay');
    await expect.poll(async () => (await activeLayer()).blend).toBe('overlay');
    await t.click('Transform', 'tap', transformPart);
    const bar = page.getByRole('toolbar', { name: 'Transform actions' });
    await t.click('Warp', 'tap', bar.getByRole('button', { name: 'Warp', exact: true }));
    await placeTransform(page, t, origin);
    await settled();
    results.push(t.finish());
    await rest();
  }

  return results;
}

/** Drags the open transform a little and applies it. */
async function placeTransform(page: Page, t: UxScenarioTracer, origin: { x: number; y: number }) {
  const done = page.getByRole('toolbar', { name: 'Transform actions' }).getByRole('button', { name: 'Done', exact: true });
  await expect(done).toBeVisible();
  await t.canvasGesture([origin, { x: origin.x + 30, y: origin.y - 20 }]);
  await t.click('Apply transform', 'tap', done);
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
