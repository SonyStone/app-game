import { resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { PNG } from 'pngjs';
import { expect, test, type PaintPage } from './support/fixtures';
import { runKitbashScenarios } from './support/kitbashScenarios';
import { installFakeShell } from './support/fakeShell';
import { runZenScenarios, zenScenarioCount } from './support/zenScenarios';
import {
  defaultOffhandZone,
  formatUxSummaryTable,
  UxScenarioTracer,
  writeUxAuditArtifacts,
  type UxAuditReport,
  type UxScenarioResult
} from './support/uxProfiler';

const viewport = { width: 1280, height: 720 };
const origin = { x: 540, y: 360 };
const workspaces = [
  { id: 'photoshop', label: 'Photoshop-like' },
  { id: 'procreate', label: 'Procreate-like' }
] as const;

type WorkspaceId = (typeof workspaces)[number]['id'];

test('profiles core artist UX scenarios across Photoshop and Procreate workspaces and builds Flight-Path Posters', async ({
  browser
}) => {
  test.setTimeout(240_000);
  const report: UxAuditReport = {
    generatedAt: new Date().toISOString(),
    viewport,
    offhandZone: defaultOffhandZone(viewport),
    workspaces: [],
    results: []
  };

  for (const ws of workspaces) {
    await withWorkspace(browser, ws.id, async (page) => {
      const screenshot = await page.screenshot({ type: 'png' });
      report.workspaces.push({
        id: ws.id,
        label: ws.label,
        screenshotDataUrl: `data:image/png;base64,${screenshot.toString('base64')}`
      });
      report.results.push(...(await runWorkspaceScenarios(page, ws.id)));
    });
    await withWorkspace(browser, ws.id, async (page) => {
      report.results.push(...(await runKitbashScenarios(page, ws.id, origin)));
    });
  }

  // The same work with the whole canvas in view: the board hidden, everything called to the pen.
  await withWorkspace(browser, 'procreate', async (page) => {
    await page.keyboard.press('Tab');
    await expect(page.locator('[data-panel]')).toHaveCount(0);
    await page.mouse.click(origin.x, origin.y, { button: 'right' });
    const screenshot = await page.screenshot({ type: 'png' });
    await page.keyboard.press('Escape');
    report.workspaces.push({
      id: 'zen',
      label: 'Zen mode',
      screenshotDataUrl: `data:image/png;base64,${screenshot.toString('base64')}`
    });
    report.results.push(...(await runZenScenarios(page, origin, createSampleImagePng)));
  }, installFakeShell);

  await withWorkspace(browser, 'procreate', async (page) => {
    await page.keyboard.press('Tab');
    report.results.push(...(await runKitbashScenarios(page, 'zen', origin)));
  });

  const outDir = resolve(process.cwd(), 'test-results/ux-scenarios');
  const { jsonPath, htmlPath } = await writeUxAuditArtifacts(outDir, report);
  console.log('\n' + formatUxSummaryTable(report));
  console.log(`\nUX audit artifacts:\n- JSON: ${jsonPath}\n- Poster: ${htmlPath}\n`);

  expect(report.results.length).toBe(workspaces.length * 26 + zenScenarioCount + 7);
  for (const r of report.results) {
    expect(r.bimanualPenPx, `${r.workspace}:${r.id} bimanual <= single-hand`).toBeLessThanOrEqual(r.roundTripPx + 2);
  }
});

/** Opens `workspace` in fresh storage with one stroke at the canvas work point, so commands act on real pixels. */
async function withWorkspace(
  browser: Browser,
  workspace: WorkspaceId,
  run: (page: Page) => Promise<void>,
  prepare?: (page: Page) => Promise<unknown>
) {
  const context = await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
  try {
    const page = await context.newPage();
    await prepare?.(page);
    await page.addInitScript((active: string) => {
      if (!localStorage.getItem('paint:workspace.choice')) {
        localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active }));
      }
    }, workspace);
    await page.goto('/?engine=worker');
    await page.waitForFunction(() => Boolean(window.__paintDebug?.getState().ready), undefined, { timeout: 25_000 });
    await page.evaluate(() => window.__paintDebug!.waitSettled());
    await paintSeedStroke(page);
    await run(page);
  } finally {
    await context.close();
  }
}

async function runWorkspaceScenarios(page: PaintPage['page'], workspace: WorkspaceId): Promise<UxScenarioResult[]> {
  const results: UxScenarioResult[] = [];
  const prefix = workspace === 'photoshop' ? 'ps' : 'pc';
  const part = (suffix: string) => page.locator(`[data-part="${prefix}-${suffix}"]`);

  // 1. Undo last stroke
  {
    const before = await docHash(page);
    const t = new UxScenarioTracer(page, {
      id: 'undo',
      title: 'Undo last stroke',
      category: 'core',
      workspace,
      par: 1,
      origin
    });
    await t.click('Undo', 'tap', part('undo').getByRole('button'));
    await waitSettled(page);
    expect(await docHash(page)).not.toBe(before);
    results.push(t.finish());
    // Redo so pixels remain on canvas for later scenarios.
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await waitSettled(page);
  }

  // 2. Switch to Eraser
  {
    const t = new UxScenarioTracer(page, {
      id: 'eraser',
      title: 'Switch to Eraser',
      category: 'core',
      workspace,
      par: 1,
      origin
    });
    await t.click('Eraser', 'tap', part('eraser').getByRole('button'));
    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().tool)).toBe('eraser');
    results.push(t.finish());
    // Return to brush tool.
    await page.keyboard.press('b');
  }

  // 3. Adjust brush size
  {
    const before = await page.evaluate(() => window.__paintDebug!.getState().brush.size);
    const t = new UxScenarioTracer(page, {
      id: 'brush-size',
      title: 'Adjust brush size',
      category: 'core',
      workspace,
      par: 1,
      origin
    });

    if (workspace === 'photoshop') {
      await t.dragBy('Size scrub', 'drag', part('size').getByRole('spinbutton'), 54, 0);
    } else {
      await t.dragBy('Size slider', 'drag', part('size').getByRole('slider'), 0, -54);
    }

    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().brush.size)).not.toBe(before);
    results.push(t.finish());
  }

  // 4. Adjust brush opacity
  {
    const before = await page.evaluate(() => window.__paintDebug!.getState().brush.opacity);
    const t = new UxScenarioTracer(page, {
      id: 'brush-opacity',
      title: 'Adjust brush opacity',
      category: 'core',
      workspace,
      par: 1,
      origin
    });

    if (workspace === 'photoshop') {
      await t.dragBy('Opacity scrub', 'drag', part('opacity').getByRole('spinbutton'), -54, 0);
    } else {
      await t.dragBy('Opacity slider', 'drag', part('opacity').getByRole('slider'), 0, 54);
    }

    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().brush.opacity)).not.toBe(before);
    results.push(t.finish());
  }

  // 5. Pick a new color
  {
    const before = await page.evaluate(() => window.__paintDebug!.getState().brush.color);
    const t = new UxScenarioTracer(page, {
      id: 'pick-color',
      title: 'Pick a new color',
      category: 'core',
      workspace,
      par: 1,
      origin
    });

    if (workspace === 'photoshop') {
      await t.clickAt('Color wheel', 'tap', part('picker'), { x: 0.78, y: 0.32 });
    } else {
      await t.click('Color swatch', 'menu', part('color').getByRole('button'));
      await t.clickAt('Color wheel', 'tap', page.locator('[data-part="pc-color-disc"]'), { x: 0.78, y: 0.32 });
    }

    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().brush.color)).not.toBe(before);
    results.push(t.finish());

    if (workspace === 'procreate') {
      // Starting a stroke on the canvas auto-dismisses the Color popover and paints immediately.
      await expect(page.locator('[data-owned]')).toHaveCount(1);
      const hashBefore = await docHash(page);
      await page.mouse.click(origin.x, origin.y);
      await waitSettled(page);
      await expect(page.locator('[data-owned]')).toHaveCount(0);
      expect(await docHash(page)).not.toBe(hashBefore);
      await page.keyboard.press('ControlOrMeta+z');
      await waitSettled(page);
    }
  }

  // 6. Switch brush preset
  {
    const before = await page.evaluate(() => window.__paintDebug!.getState().brush.id);
    const t = new UxScenarioTracer(page, {
      id: 'switch-brush',
      title: 'Switch brush preset',
      category: 'core',
      workspace,
      par: 2,
      origin
    });
    await t.click('Brushes', 'menu', part('brushes').getByRole('button'));
    const otherPreset = page.locator('[role="listbox"] [role="option"][aria-selected="false"]').first();
    await t.click('Choose preset', 'tap', otherPreset);
    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().brush.id)).not.toBe(before);
    await page.keyboard.press('Escape');
    results.push(t.finish());
  }

  // 7. Open Brush Studio (tune active brush)
  {
    const t = new UxScenarioTracer(page, {
      id: 'brush-settings',
      title: 'Open Brush Studio',
      category: 'core',
      workspace,
      par: 1,
      origin
    });

    if (workspace === 'photoshop') {
      await t.click('Brush settings', 'menu', part('brush-settings').getByRole('button'));
    } else {
      await t.click('Brushes', 'menu', part('brushes').getByRole('button'));
      await t.click('Brush settings', 'menu', page.getByRole('button', { name: 'Brush settings', exact: true }));
    }

    await expect(page.getByRole('dialog', { name: 'Brush studio' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Brush studio' })).toBeHidden();
    results.push(t.finish());
  }

  // 8. Create a new layer
  {
    const before = await page.evaluate(() => window.__paintDebug!.getState().layers.length);
    const t = new UxScenarioTracer(page, {
      id: 'new-layer',
      title: 'Create a new layer',
      category: 'layers',
      workspace,
      par: 1,
      origin
    });

    if (workspace === 'procreate') {
      await t.click('Layers', 'menu', part('layers').getByRole('button'));
    }

    await t.click('New layer', 'tap', page.getByRole('button', { name: 'New layer', exact: true }));
    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().layers.length)).toBe(before + 1);
    results.push(t.finish());

    if (workspace === 'procreate') {
      // Returning to the canvas auto-dismisses the Layers popover; undo restores the seeded painted layer.
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-owned]')).toHaveCount(0);
    }

    // Delete the freshly created empty layer via undo so the seeded painted layer stays active.
    await page.keyboard.press('ControlOrMeta+z');
    await waitSettled(page);
  }

  // 9. Add a layer mask
  {
    const layerName = await page.evaluate(() => {
      const s = window.__paintDebug!.getState();
      return s.layers.find((l) => l.id === s.activeId)!.name;
    });
    const t = new UxScenarioTracer(page, {
      id: 'add-mask',
      title: 'Add a layer mask',
      category: 'layers',
      workspace,
      par: 2,
      origin
    });

    if (workspace === 'procreate') {
      await t.click('Layers', 'menu', part('layers').getByRole('button'));
    }

    await t.click('Layer properties', 'menu', page.getByRole('button', { name: `Layer properties for ${layerName}` }));
    await t.click('Add mask', 'tap', page.getByRole('button', { name: 'Add mask', exact: true }));
    await waitSettled(page);
    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().activeTarget)).toBe('mask');
    results.push(t.finish());

    if (workspace === 'procreate') {
      // Pressing the canvas auto-dismisses both the Layer properties popover and the owned Layers panel in one press.
      await expect(page.locator('[data-owned]')).toHaveCount(1);
      await page.mouse.click(origin.x, origin.y);
      await waitSettled(page);
      await expect(page.locator('[data-owned]')).toHaveCount(0);
      await expect(page.getByRole('dialog', { name: `Layer properties: ${layerName}` })).toHaveCount(0);
    } else {
      await page.keyboard.press('Escape');
    }

    // Undo any verification tap and the mask so subsequent selection scenarios act directly on the painted layer.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const target = await page.evaluate(() => window.__paintDebug!.getState().activeTarget);
      if (target !== 'mask') {
        break;
      }

      await page.keyboard.press('ControlOrMeta+z');
      await waitSettled(page);
    }
  }

  // 10. Select area and delete contents
  {
    const before = await docHash(page);
    const t = new UxScenarioTracer(page, {
      id: 'delete-selection',
      title: 'Select area & delete pixels',
      category: 'selection',
      workspace,
      par: 2,
      origin
    });
    await t.click('Lasso tool', 'tap', part('lasso').getByRole('button'));
    await t.canvasGesture(lassoSquare(origin, 75));
    await t.click(
      'Delete',
      'tap',
      page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: 'Delete', exact: true })
    );
    await waitSettled(page);
    expect(await docHash(page)).not.toBe(before);
    results.push(t.finish());
    // Restore deleted pixels and return to brush.
    await page.keyboard.press('ControlOrMeta+z');
    await waitSettled(page);
    await page.keyboard.press('b');
  }

  // 11. Select area and transform
  {
    const t = new UxScenarioTracer(page, {
      id: 'transform-selection',
      title: 'Select area & transform',
      category: 'selection',
      workspace,
      par: 2,
      origin
    });
    await t.click('Lasso tool', 'tap', part('lasso').getByRole('button'));
    await t.canvasGesture(lassoSquare(origin, 75));
    await t.click('Transform selection', 'tap', page.getByRole('button', { name: 'Transform selection' }));
    await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible();
    await t.canvasGesture([origin, { x: origin.x + 30, y: origin.y - 20 }]);
    await t.click('Apply transform', 'tap', page.getByRole('button', { name: 'Done', exact: true }));
    await waitSettled(page);
    results.push(t.finish());
    await page.keyboard.press('Escape');
    await waitSettled(page);
    await page.keyboard.press('b');
    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().tool)).toBe('brush');
  }

  // 12. Add a new brush tile onto the workspace
  {
    const partsBefore = await page.locator('[data-part]').count();
    const t = new UxScenarioTracer(page, {
      id: 'add-brush-to-board',
      title: 'Add a brush tile to screen',
      category: 'workspace',
      workspace,
      par: 2,
      origin
    });
    await t.click('Brushes', 'menu', part('brushes').getByRole('button'));
    await t.click('Pin to board', 'tap', page.getByRole('button', { name: 'Pin to board', exact: true }));
    await expect.poll(() => page.locator('[data-part]').count()).toBeGreaterThan(partsBefore);
    results.push(t.finish());
  }

  // 13. Workflow 1: First-time try 10 brushes (stroke -> next brush -> stroke x10) & mark favorites
  {
    const t = new UxScenarioTracer(page, {
      id: 'try-10-brushes',
      title: 'Try 10 brushes & pick favorites',
      category: 'workflow',
      workspace,
      par: 12,
      origin,
      missingCapabilities: ['No next/prev brush stepper']
    });

    await t.click('Brushes', 'menu', part('brushes').getByRole('button'));
    await t.click('Keep open', 'tap', page.getByRole('button', { name: 'Keep open', exact: true }));
    const options = page.locator('[role="listbox"] [role="option"]');
    const count = await options.count();

    for (let i = 0; i < 10; i += 1) {
      const target = options.nth(i % count);
      await target.scrollIntoViewIfNeeded();
      await t.click(`Pick brush #${i + 1}`, 'tap', target);
      if (i === 2) {
        await t.click('Favorite', 'tap', page.getByRole('button', { name: 'Favorite', exact: true }));
      }

      await t.canvasGesture([
        { x: origin.x - 50, y: origin.y - 60 + i * 12 },
        { x: origin.x + 50, y: origin.y - 60 + i * 12 }
      ]);
      await waitSettled(page);
    }

    // Past the Eraser preset, the list goes on painting.
    expect(await page.evaluate(() => window.__paintDebug!.getState().tool)).toBe('brush');
    await page.keyboard.press('Escape');
    await expect(options).toHaveCount(0);

    results.push(t.finish());
    // Back to Soft round for the scenarios after this one.
    await page.keyboard.press('b');
    await page.evaluate(() => window.__paintDebug!.dispatch('brush.usePreset', { id: 'builtin:soft-round' }));
    await waitSettled(page);
  }

  // 14. Workflow 2: Tune brush -> test stroke -> revert param -> pin param to board
  {
    const partsBefore = await page.locator('[data-part]').count();
    const t = new UxScenarioTracer(page, {
      id: 'tune-brush-and-pin',
      title: 'Tune brush, revert & pin param',
      category: 'workflow',
      workspace,
      par: 5,
      origin
    });

    if (workspace === 'photoshop') {
      await t.click('Brush settings', 'menu', part('brush-settings').getByRole('button'));
    } else {
      await t.click('Brushes', 'menu', part('brushes').getByRole('button'));
      await t.click('Brush settings', 'menu', page.getByRole('button', { name: 'Brush settings', exact: true }));
    }

    const studio = page.getByRole('dialog', { name: 'Brush studio' });
    await expect(studio).toBeVisible();
    const firstSlider = studio.locator('[role="slider"]').first();
    await t.dragBy('Tweak parameter', 'drag', firstSlider, 45, 0);
    const pad = studio.getByRole('region', { name: 'Drawing pad' });
    const padBox = (await pad.boundingBox())!;
    await t.canvasGesture([
      { x: padBox.x + 40, y: padBox.y + padBox.height / 2 },
      { x: padBox.x + padBox.width - 40, y: padBox.y + padBox.height / 2 }
    ]);
    await t.click("Back to the preset's value", 'tap', firstSlider.locator('[data-saved-mark]'));
    await expect(firstSlider.locator('[data-saved-mark]')).toHaveCount(0);
    const pinGrip = studio.locator('button[aria-label^="Put "][aria-pressed="false"]').first();
    await t.click('Pin setting to board', 'tap', pinGrip);
    await expect.poll(() => page.locator('[data-part]').count()).toBeGreaterThan(partsBefore);
    await t.click('Done studio', 'tap', studio.getByRole('button', { name: 'Done', exact: true }));
    await expect(studio).toBeHidden();
    results.push(t.finish());
  }

  // 15. Workflow 3: Erase stroke using the SAME brush
  {
    const t = new UxScenarioTracer(page, {
      id: 'erase-same-brush',
      title: 'Erase with the SAME brush',
      category: 'workflow',
      workspace,
      par: 1,
      origin
    });
    // Erasing with the brush in use is painting with the clear color, held by the free hand: its key at a desk, its
    // tile between the sliders on a tablet.
    const erase = async () => {
      await t.canvasGesture([
        { x: origin.x - 40, y: origin.y },
        { x: origin.x + 40, y: origin.y }
      ]);
      await waitSettled(page);
    };
    const before = await docHash(page);
    if (workspace === 'photoshop') {
      await t.holdKey('Hold C', 'c', erase);
    } else {
      await t.hold('Hold Clear color', part('clear').getByRole('button'), erase);
    }

    expect(await docHash(page)).not.toBe(before);
    results.push(t.finish());
  }

  // 16. Workflow 4: Erase stroke using a dedicated eraser / different brush
  {
    const t = new UxScenarioTracer(page, {
      id: 'erase-other-brush',
      title: 'Erase with a different brush',
      category: 'workflow',
      workspace,
      par: 2,
      origin
    });
    // The eraser keeps a brush of its own, chosen once.
    const erase = async () => {
      await t.canvasGesture([
        { x: origin.x - 40, y: origin.y + 20 },
        { x: origin.x + 40, y: origin.y + 20 }
      ]);
      await waitSettled(page);
    };
    if (workspace === 'photoshop') {
      await t.holdKey('Hold E', 'e', erase);
    } else {
      await t.click('Eraser', 'tap', part('eraser').getByRole('button'));
      await erase();
      await t.click('Back to brush', 'tap', part('eraser').getByRole('button'));
    }

    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().tool)).toBe('brush');
    results.push(t.finish());
  }

  // 17. Workflow 5: Add smoothing slider -> adjust -> remove slider from board
  {
    const t = new UxScenarioTracer(page, {
      id: 'smoothing-temp-slider',
      title: 'Temp smoothing slider: add, tune, remove',
      category: 'workflow',
      workspace,
      par: 3,
      origin,
      missingCapabilities: ['No global smoothing override']
    });

    if (workspace === 'photoshop') {
      await t.click('Brush settings', 'menu', part('brush-settings').getByRole('button'));
    } else {
      await t.click('Brushes', 'menu', part('brushes').getByRole('button'));
      await t.click('Brush settings', 'menu', page.getByRole('button', { name: 'Brush settings', exact: true }));
    }

    const studio = page.getByRole('dialog', { name: 'Brush studio' });
    await t.click(
      'Smoothing category',
      'menu',
      studio.getByRole('navigation').getByRole('button', { name: /Smoothing|Stroke/i }).first()
    );
    const smoothingPin = studio.locator('button[aria-label^="Put Smoothing on the board"]');
    await t.click('Pin Smoothing to board', 'tap', smoothingPin);
    await t.click('Done studio', 'tap', studio.getByRole('button', { name: 'Done', exact: true }));
    await expect(studio).toBeHidden();

    const smoothingPart = page.locator('[data-panel] [data-part-kind="value:brush:smoothing"]');
    await t.dragBy('Tune Smoothing slider', 'drag', smoothingPart, 48, 0);
    await t.canvasGesture([
      { x: origin.x - 50, y: origin.y - 20 },
      { x: origin.x + 50, y: origin.y - 20 }
    ]);
    await waitSettled(page);

    // The studio opens on the category it was left on, where the same pin takes the slider away.
    if (workspace === 'photoshop') {
      await t.click('Brush settings', 'menu', part('brush-settings').getByRole('button'));
    } else {
      await t.click('Brushes', 'menu', part('brushes').getByRole('button'));
      await t.click('Brush settings', 'menu', page.getByRole('button', { name: 'Brush settings', exact: true }));
    }

    await t.click('Unpin Smoothing', 'tap', smoothingPin);
    await expect(smoothingPart).toHaveCount(0);
    await t.click('Done studio', 'tap', studio.getByRole('button', { name: 'Done', exact: true }));
    await expect(studio).toBeHidden();
    results.push(t.finish());
  }

  // 18. Workflow 6: Annotations — place image -> draw red lines -> export PNG
  {
    const layersBefore = await page.evaluate(() => window.__paintDebug!.getState().layers.length);
    const samplePng = createSampleImagePng(280, 180);
    const t = new UxScenarioTracer(page, {
      id: 'annotate-image',
      title: 'Annotate: place image, red lines, export',
      category: 'workflow',
      workspace,
      par: 4,
      origin
    });
    if (workspace === 'photoshop') {
      // At a desk the screenshot is already on the clipboard.
      await copyPng(page, samplePng);
      await t.key('Paste picture', 'ControlOrMeta+v');
      await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().layers.length)).toBe(layersBefore + 1);
    } else {
      await t.click('File', 'menu', part('file').getByRole('button'));
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 8000 }),
        t.click('Open picture', 'tap', page.getByRole('menuitem', { name: /Open drawing/ }))
      ]);
      await chooser.setFiles({ name: 'screenshot.png', mimeType: 'image/png', buffer: samplePng });
      // The picture opens framed, with a layer for the notes.
      await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().layers.length)).toBe(layersBefore + 2);
    }

    await waitSettled(page);

    if (workspace === 'photoshop') {
      await t.clickAt('Pick red', 'tap', part('picker'), { x: 0.92, y: 0.5 });
    } else {
      await t.click('Color swatch', 'menu', part('color').getByRole('button'));
      await t.clickAt('Pick red', 'tap', page.locator('[data-part="pc-color-disc"]'), { x: 0.92, y: 0.5 });
    }

    await t.canvasGesture([
      { x: origin.x - 60, y: origin.y - 30 },
      { x: origin.x + 60, y: origin.y + 30 }
    ]);
    await waitSettled(page);

    await copyPng(page, createSampleImagePng(1, 1));
    if (workspace === 'photoshop') {
      await t.key('Copy picture', 'ControlOrMeta+c');
      await expect.poll(() => clipboardImageWidth(page)).toBeGreaterThan(1);
    } else {
      const bar = page.getByRole('toolbar', { name: 'Picture' });
      await t.click('Copy picture', 'tap', bar.getByRole('button', { name: 'Copy picture' }));
      // At its own size, without the canvas around it.
      await expect.poll(() => clipboardImageWidth(page)).toBe(280);
      await bar.getByRole('button', { name: 'Close picture' }).click();
    }

    results.push(t.finish());
  }

  // 19. Workflow 7: Collage — place image -> cut 2 elements to new layers -> delete source image
  {
    const layersBefore = await page.evaluate(() => window.__paintDebug!.getState().layers.length);
    const samplePng = createSampleImagePng(320, 200);
    const t = new UxScenarioTracer(page, {
      id: 'collage-cutouts',
      title: 'Collage: 2 cutouts to layers, delete source',
      category: 'workflow',
      workspace,
      par: 6,
      origin
    });
    if (workspace === 'procreate') {
      await t.click('File', 'menu', part('file').getByRole('button'));
    } else {
      await t.click('Options', 'mode', part('menu').getByRole('button'));
      await t.click(
        'File section',
        'menu',
        page
          .getByRole('dialog', { name: 'Parts and Options' })
          .getByRole('navigation', { name: 'Parts and options' })
          .getByRole('button', { name: 'File', exact: true })
      );
    }

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 8000 }),
      t.click('Place image', 'tap', page.getByRole('menuitem', { name: /Place image/ }))
    ]);
    await chooser.setFiles({ name: 'collage-source.png', mimeType: 'image/png', buffer: samplePng });
    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().layers.length)).toBe(layersBefore + 1);
    await waitSettled(page);
    const sourceLayerName = await page.evaluate(() => {
      const s = window.__paintDebug!.getState();
      return s.layers.find((l) => l.id === s.activeId)!.name;
    });

    // Cutout #1
    await t.click('Lasso #1', 'tap', part('lasso').getByRole('button'));
    await t.canvasGesture(lassoSquare({ x: origin.x - 45, y: origin.y }, 35));
    await t.click('Copy to new layer #1', 'tap', page.getByRole('button', { name: 'Copy to new layer' }));
    await waitSettled(page);
    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().layers.length)).toBe(layersBefore + 2);

    // The lasso stays, and the next piece comes from the same picture although the first piece's layer is active.
    await t.canvasGesture(lassoSquare({ x: origin.x + 45, y: origin.y }, 35));
    await t.click('Copy to new layer #2', 'tap', page.getByRole('button', { name: 'Copy to new layer' }));
    await waitSettled(page);
    await expect.poll(() => page.evaluate(() => window.__paintDebug!.getState().layers.length)).toBe(layersBefore + 3);

    // Delete original source image layer from the layers header
    if (workspace === 'procreate') {
      await t.click('Layers (delete source)', 'menu', part('layers').getByRole('button'));
    }
    await t.click(
      'Select source to delete',
      'tap',
      page.getByRole('button', { name: `Select layer ${sourceLayerName}`, exact: true })
    );
    await t.click('Delete source layer', 'tap', page.getByRole('button', { name: 'Delete layer', exact: true }));
    await waitSettled(page);
    await expect
      .poll(() => page.evaluate((name) => window.__paintDebug!.getState().layers.some((l) => l.name === name), sourceLayerName))
      .toBe(false);

    if (workspace === 'procreate') {
      await page.keyboard.press('Escape');
    }

    results.push(t.finish());
  }

  return results;
}

function createSampleImagePng(width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      png.data[i] = 45 + Math.round((x / width) * 180);
      png.data[i + 1] = 110 + Math.round((y / height) * 110);
      png.data[i + 2] = 210;
      png.data[i + 3] = 255;
    }
  }

  return PNG.sync.write(png);
}

/** Puts `png` on the system clipboard, as a screenshot tool does. */
function copyPng(page: Page, png: Buffer) {
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
  }, png.toString('base64'));
}

/** The width of the picture on the system clipboard; 0 without one. */
function clipboardImageWidth(page: Page) {
  return page.evaluate(async () => {
    try {
      const [item] = await navigator.clipboard.read();
      return item?.types.includes('image/png')
        ? (await createImageBitmap(await item.getType('image/png'))).width
        : 0;
    } catch {
      // The clipboard changed while it was read, as when the picture is just being written; the next poll sees it.
      return 0;
    }
  });
}

async function paintSeedStroke(page: PaintPage['page']) {
  await page.evaluate(() =>
    window.__paintDebug!.synthStroke({
      coordinates: 'viewport',
      points: [
        { x: 480, y: 360, time: 0, pressure: 0.9 },
        { x: 540, y: 345, time: 50, pressure: 0.9 },
        { x: 600, y: 375, time: 100, pressure: 0.9 }
      ]
    })
  );
  await waitSettled(page);
}

function lassoSquare(center: { x: number; y: number }, radius: number) {
  return [
    { x: center.x - radius, y: center.y - radius },
    { x: center.x + radius, y: center.y - radius },
    { x: center.x + radius, y: center.y + radius },
    { x: center.x - radius, y: center.y + radius },
    { x: center.x - radius, y: center.y - radius }
  ];
}

function docHash(page: PaintPage['page']) {
  return page.evaluate(() => window.__paintDebug!.getDocumentHash());
}

function waitSettled(page: PaintPage['page']) {
  return page.evaluate(() => window.__paintDebug!.waitSettled());
}
