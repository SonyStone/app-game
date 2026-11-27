/* global window, performance, localStorage, document, console, getComputedStyle, Event, scrollX, scrollY, visualViewport */
import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { catalogTile, enterEdit, exitEdit, openParts, optionsPanel, waitForBoard } from './legoEditing.mjs';
import { verifyWindowFixes } from './legoWindowFixesVerification.mjs';

/** Exercises real worker-backed LEGO controls and layer gestures in isolated storage. */
export async function verifyLegoFeatures(browser, url, output, masterUrl) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 2,
    hasTouch: true
  });
  await context.addInitScript(() => {
    window.paintCommands = [];
    window.paintEvents = [];
    const Original = window.Worker;
    window.Worker = class extends Original {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', ({ data }) => {
          if (data.type === 'state') {
            window.paintState = data;
          }

          if (data.type === 'layer-thumbnails') {
            window.paintEvents.push({ type: data.type, at: performance.now() });
          }
        });
      }
      postMessage(data, ...args) {
        if (data?.type && !['init', 'samples'].includes(data.type)) {
          window.paintCommands.push({ ...data, at: performance.now() });
        }

        return super.postMessage(data, ...args);
      }
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  try {
    await verifyWindowFixes(page, context, url, output);
    await verifyControls(page, context, url, output);
    await verifySymmetrySizes(page, url, output);
    await verifyLayers(page, context, url, output);
    await verifyNumberTiles(page, url, output);
    await verifyOtherVariants(page, url, output);
    if (masterUrl) {
      await compareVariantPanels(browser, url, masterUrl, output);
    }
    assert.deepEqual(errors, [], 'feature workflows have no uncaught errors');
  } catch (error) {
    await writeFile(
      `${output}/features-failure.json`,
      JSON.stringify(
        await page.evaluate(() => ({
          commands: window.paintCommands,
          state: window.paintState,
          board: JSON.parse(localStorage.getItem('paint.lego'))
        })),
        null,
        2
      )
    ).catch(() => {});
    await page.screenshot({ path: `${output}/features-failure.png` }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

/** Places actual box tiles, draws with symmetry/QuickShape, and opens pressure calibration. */
async function verifyControls(page, context, url, output) {
  await page.goto(`${url}/variants.html#lego`);
  await waitForBoard(page);
  await page.waitForFunction(() => window.paintState?.document.layers.length);
  await enterEdit(page);
  const box = page.getByRole('dialog', { name: 'Parts and Options' });
  // Each placement closes the sheet. Drag the actual box tiles into free board space.
  for (const [i, title] of ['Symmetry', 'QuickShape', 'Pressure calibration'].entries()) {
    const placed = page.locator(
      `[data-part-kind="action:${['symmetry', 'quickshape', 'pressure'][i]}"][data-mode="edit"]`
    );
    const previous = await placed.count();
    await openParts(page);
    const tile = await catalogTile(box, title);
    const rect = await tile.boundingBox();
    await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.mouse.down();
    await page.mouse.move(600 + i * 130, 350, { steps: 16 });
    await page.mouse.up();
    await box.waitFor({ state: 'detached' });
    await expect(placed).toHaveCount(previous + 1);
  }
  await page.screenshot({ path: `${output}/features-placed-from-box.png` });
  const board = await page.evaluate(() => JSON.parse(localStorage.getItem('paint.lego')).board);
  const added = Object.fromEntries(
    ['symmetry', 'quickshape', 'pressure'].map((id) => [
      id,
      board.panels
        .flatMap((p) => p.parts)
        .filter((p) => p.kind === `action:${id}`)
        .at(-1)
    ])
  );
  for (const part of Object.values(added)) {
    assert.ok(part);
  }

  await exitEdit(page);
  // Compact symmetry toggles the actual document feature and enables the guide.
  await page.locator(`[data-part="${added.symmetry.id}"] button`).click();
  await page.getByLabel('Paint symmetry guide').waitFor();
  await page.waitForFunction(() =>
    window.paintCommands.some((c) => c.type === 'feature' && c.command.mode === 'vertical')
  );
  const cdp = await context.newCDPSession(page);
  const stroke = async (hold = false) => {
    for (let i = 0; i <= 16; i++) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: i === 0 ? 'mousePressed' : 'mouseMoved',
        x: 700 + i * 10,
        y: 580 + Math.sin(i / 5) * 10,
        button: 'left',
        buttons: 1,
        clickCount: 1,
        pointerType: 'pen',
        force: 0.7
      });
    }
    if (hold) {
      await page.waitForTimeout(1000);
    }

    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: 860,
      y: 580,
      button: 'left',
      buttons: 0,
      clickCount: 1,
      pointerType: 'pen'
    });
    await page.waitForTimeout(400);
  };
  await stroke();
  await page.screenshot({ path: `${output}/symmetry-stroke.png` });
  const quick = page.locator(`[data-part="${added.quickshape.id}"] button`);
  if ((await quick.getAttribute('aria-pressed')) === 'true') {
    await quick.click();
  }

  await expect(quick).toHaveAttribute('aria-pressed', 'false');
  await stroke(true);
  assert.equal(await page.evaluate(() => window.paintCommands.filter((c) => c.type === 'replace-stroke').length), 0);
  await quick.click();
  await stroke(true);
  await page.waitForFunction(() => window.paintCommands.some((c) => c.type === 'replace-stroke'));
  await page.screenshot({ path: `${output}/quickshape-stroke.png` });
  await page.locator(`[data-part="${added.pressure.id}"] button`).click();
  // Pressure calibration opens the brush studio on its Pen page, where the pen's curve lives; Escape closes it.
  const studio = page.getByRole('dialog', { name: 'Brush studio' });
  await studio.locator('[data-pen-pane]').waitFor();
  await page.screenshot({ path: `${output}/pressure-window.png` });
  await page.keyboard.press('Escape');
  await studio.waitFor({ state: 'detached' });
  await enterEdit(page);
  const symmetryPart = page.locator(`[data-part="${added.symmetry.id}"]`);
  await symmetryPart.click({ position: { x: 8, y: 8 } });
  // Grow it to 3×2, where it has room for its mode chooser (88 × 56 px), by whole cells of the grid in use.
  const pitch = (await cellSize(page)) + 4;
  const from = await symmetryPart.boundingBox();
  const corner = await page.getByLabel('Resize', { exact: true }).boundingBox();
  const grow = { x: 3 * pitch - (from.width + 4), y: 2 * pitch - (from.height + 4) };
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + corner.width / 2 + grow.x, corner.y + corner.height / 2 + grow.y, { steps: 12 });
  await page.mouse.up();
  await exitEdit(page);
  const modes = symmetryPart.getByRole('combobox', { name: 'Paint symmetry mode' });
  for (const mode of ['off', 'vertical', 'horizontal', 'dual', 'diagonal', 'radial', 'mandala']) {
    await modes.selectOption(mode);
    await page.waitForFunction(
      (mode) => window.paintCommands.filter((c) => c.type === 'feature').at(-1)?.command.mode === mode,
      mode
    );
  }
  await symmetryPart.getByRole('button', { name: 'Symmetry', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Paint symmetry mode"]').value === 'off');
  await symmetryPart.getByRole('button', { name: 'Symmetry', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Paint symmetry mode"]').value === 'mandala');
  const caption = symmetryPart.locator('button span');
  assert.equal(await caption.innerText(), 'Symmetry');
  // The chooser takes a row of the grid less its 4 px insets (`.symmetryPart`), as one-row controls do.
  const chooserHeight = (await modes.boundingBox()).height;
  assert.ok(
    chooserHeight >= (await cellSize(page)) - 9,
    `symmetry mode touch height: ${chooserHeight}, cell ${await cellSize(page)}`
  );
  assert.ok(await caption.evaluate((element) => element.scrollWidth <= element.clientWidth), 'mode label fits at 3×2');
  await page.screenshot({ path: `${output}/symmetry-mode-chooser.png` });
  console.log('PASS placement, symmetry stroke, QuickShape disabled/enabled held strokes, pressure on the Pen page');
  await writeFile(
    `${output}/feature-browser-state.json`,
    JSON.stringify(
      await page.evaluate(() => ({
        commands: window.paintCommands,
        state: window.paintState,
        board: JSON.parse(localStorage.getItem('paint.lego'))
      })),
      null,
      2
    )
  );
}

/** The grid's cell edge in CSS pixels, as the editor sets it on `--lego-cell`. */
async function cellSize(page) {
  return page
    .locator('[style*="--lego-cell"]')
    .first()
    .evaluate((element) => parseFloat(getComputedStyle(element).getPropertyValue('--lego-cell')));
}

/** Verifies the flat number tile theme against the actual Desktop kit and a 2×1 layer-opacity part. */
async function verifyNumberTiles(page, url, output) {
  await page.goto(`${url}/variants.html#lego`);
  await waitForBoard(page);
  await page.evaluate(async () => {
    const { createKits } = await import('/src/variants/lego/kits.ts');
    const kit = createKits()
      .kits()
      .find((kit) => kit.id === 'ready:desktop-color');
    localStorage.setItem('paint.lego.workspaces', JSON.stringify({ version: 1, active: 'custom' }));
    localStorage.setItem(
      'paint.lego',
      JSON.stringify({
        version: 3,
        board: {
          panels: [
            { id: 'desktop-number-kit', at: { x: 0.15, y: 0.15 }, parts: kit.parts },
            {
              id: 'layer-number',
              at: { x: 0.55, y: 0.15 },
              parts: [
                {
                  id: 'layer-number-part',
                  kind: 'value:layer-opacity',
                  cell: { column: 0, row: 0 },
                  span: { columns: 2, rows: 1 },
                  looks: { '2x1': 'number' }
                }
              ]
            }
          ]
        }
      })
    );
  });
  await page.reload();
  await page.getByRole('spinbutton', { name: 'Layer opacity', exact: true }).waitFor();
  for (const label of ['Hue', 'Saturation', 'Brightness', 'Layer opacity']) {
    const input = page.getByRole('spinbutton', { name: label, exact: true });
    assert.equal(
      await input.evaluate((input) => getComputedStyle(input.parentElement).getPropertyValue('--scrub-fill').trim()),
      'transparent'
    );
    assert.ok(await input.evaluate((input) => input.scrollWidth <= input.clientWidth), `${label} number fits`);
  }
  await page
    .locator('[data-panel="desktop-number-kit"]')
    .screenshot({ path: `${output}/desktop-color-hsv-number.png` });
  await page.locator('[data-panel="layer-number"]').screenshot({ path: `${output}/layer-opacity-number.png` });
  console.log('PASS flat layer opacity and Desktop color H/S/V number tiles at 2× device scale');
}

/** Checks guarded edits, top-layer dismissal, native touch scrolling, resizing and idle-only thumbnails. */
async function verifyLayers(page, context, url, output) {
  await page.goto(`${url}/variants.html#lego`);
  await waitForBoard(page);
  await page.evaluate(async (optionsPanel) => {
    const { layersKit } = await import('/src/variants/lego/layersKit.ts');
    const part = (id, kind, column = 0) => ({ id, kind, cell: { column, row: 0 }, span: { columns: 2, rows: 1 } });
    localStorage.setItem('paint.lego.workspaces', JSON.stringify({ version: 1, active: 'custom' }));
    localStorage.setItem(
      'paint.lego',
      JSON.stringify({
        version: 3,
        board: {
          panels: [
            {
              id: 'buttons',
              at: { x: 0.05, y: 0.15 },
              parts: [
                part('swatch', 'color:swatch'),
                { ...part('undo', 'action:undo'), cell: { column: 0, row: 1 }, span: { columns: 1, rows: 1 } },
                { ...part('redo', 'action:redo'), cell: { column: 1, row: 1 }, span: { columns: 1, rows: 1 } },
                part('layers', 'action:layers', 2),
                part('layers-two', 'action:layers', 4)
              ]
            },
            {
              id: 'layers-panel',
              owner: 'layers',
              at: { x: 0, y: 0 },
              window: { name: 'Layers' },
              parts: layersKit.parts
            },
            {
              id: 'layers-two-panel',
              owner: 'layers-two',
              at: { x: 0.8, y: 0.1 },
              window: { name: 'Other Layers', placed: true },
              parts: layersKit.parts.map((part) => ({ ...part, id: `two-${part.id}` }))
            },
            {
              id: 'swatch-panel',
              owner: 'swatch',
              at: { x: 0, y: 0 },
              window: { name: 'Colors', open: true },
              parts: [part('hex', 'color:hex')]
            },
            optionsPanel
          ]
        }
      })
    );
  }, optionsPanel);
  await page.reload();
  const panel = page.locator('[data-panel="layers-panel"]');
  const panelTwo = page.locator('[data-panel="layers-two-panel"]');
  const handle = panel.locator('[data-floating-grip]');
  await handle.waitFor();
  await expect(page.locator('[data-part="layers"], [data-part="layers-two"]')).toHaveCount(0);
  await expect(panelTwo.locator('[data-floating-grip]')).toBeVisible();
  await expect(page.locator('[data-panel="swatch-panel"] [data-floating-grip]')).toHaveCount(0);
  await page.screenshot({ path: `${output}/floating-layers-live.png` });
  // A color folder still closes outside; floating panels remain visible while painting.
  await page.locator('[data-part="swatch"] button').click();
  const folder = page.locator('[data-panel="swatch-panel"]');
  await expect(folder).toBeVisible();
  await page.mouse.click(1000, 800);
  await expect(folder).toHaveCount(0);
  await expect(panel).toBeVisible();
  const initial = await handle.boundingBox();
  await page.mouse.move(initial.x + 8, initial.y + initial.height / 2);
  await page.mouse.down();
  await page.mouse.move(initial.x + 188, initial.y + initial.height / 2 + 30, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => handle.boundingBox().then((rect) => Math.round(rect.x))).toBe(Math.round(initial.x + 180));
  const add = panel.getByRole('button', { name: 'Add layer', exact: true });
  await add.waitFor({ timeout: 60000 });
  await page.waitForFunction(() => window.paintState?.document.layers.length);
  await add.click();
  await page.waitForFunction(() => window.paintState.document.layers.length === 2);
  await panel.getByRole('button', { name: 'Select Layer 1', exact: true }).click();
  await page.waitForFunction(
    () => window.paintState.document.layers.find((l) => l.id === window.paintState.document.activeId).name === 'Layer 1'
  );
  await panel.getByRole('button', { name: 'Move layer up', exact: true }).click();
  await page.waitForFunction(() => window.paintState.document.layers.at(-1).name === 'Layer 1');
  const grip = await panel.getByLabel('Reorder Layer 1', { exact: true }).boundingBox();
  const target = await panel.getByRole('button', { name: 'Select Layer 2', exact: true }).boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, target.y + target.height / 2, { steps: 15 });
  await page.mouse.up();
  await page.waitForFunction(() => window.paintState.document.layers[0].name === 'Layer 1');
  await panel.getByRole('button', { name: 'Hide Layer 1', exact: true }).click();
  await panel.getByRole('button', { name: 'Show Layer 1', exact: true }).waitFor();
  const opacity = panel.getByRole('spinbutton', { name: 'Layer opacity' });
  // A real tap and Enter exercise Solid 2's deferred writes in the keyboard path too.
  await opacity.click();
  await opacity.fill('40');
  await opacity.press('Enter');
  await page.waitForFunction(
    () =>
      window.paintState.document.layers.find((layer) => layer.id === window.paintState.document.activeId).opacity ===
      0.4
  );
  await opacity.press('ArrowDown');
  await page.waitForFunction(
    () =>
      window.paintState.document.layers.find((layer) => layer.id === window.paintState.document.activeId).opacity ===
      0.39
  );
  await opacity.blur();
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForFunction(() => document.querySelector('[aria-label="Layer opacity"]').value === '40');
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForFunction(() => document.querySelector('[aria-label="Layer opacity"]').value === '100');
  const rect = await opacity.boundingBox();
  await page.evaluate(() => {
    window.paintCommands = [];
  });
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2 - 60, rect.y + rect.height / 2, { steps: 15 });
  assert.equal(await page.evaluate(() => window.paintCommands.filter((c) => c.type === 'layer').length), 0);
  await page.mouse.up();
  await page.waitForFunction(() => window.paintCommands.some((c) => c.type === 'layer'));
  assert.equal(await page.evaluate(() => window.paintCommands.filter((c) => c.type === 'layer').length), 1);
  await page.waitForFunction(() => document.querySelector('[aria-label="Layer opacity"]').value !== '100');
  const afterOpacity = await opacity.inputValue();
  assert.notEqual(afterOpacity, '100');
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForFunction(() => document.querySelector('[aria-label="Layer opacity"]').value === '100');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await page.waitForFunction(
    (value) => document.querySelector('[aria-label="Layer opacity"]').value === value,
    afterOpacity
  );
  const blend = panel.getByRole('button', { name: 'Layer blend mode', exact: true });
  await blend.click();
  const menu = page.getByRole('listbox', { name: 'Layer blend modes' });
  await menu.waitFor();
  // The list sits in the picker's top-layer popover.
  assert.equal(await menu.evaluate((e) => e.closest('[popover]').matches(':popover-open')), true);
  const geometry = await menu.evaluate((e) => {
    const r = e.getBoundingClientRect();
    const tile = document.querySelector('[data-panel="layers-panel"]').getBoundingClientRect();
    return {
      x: r.x,
      y: r.y,
      bottom: r.bottom,
      right: r.right,
      tileTop: tile.top,
      hit: e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + 20))
    };
  });
  assert.ok(geometry.hit);
  assert.ok(geometry.bottom <= 992 && geometry.right <= 1432, JSON.stringify(geometry));
  await page.screenshot({ path: `${output}/layers-blend-top-layer.png` });
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('option', { name: 'Multiply', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  await page.waitForFunction(
    () =>
      window.paintState.document.layers.find((l) => l.id === window.paintState.document.activeId).blend === 'multiply'
  );
  await expect(blend).toHaveText('Multiply');
  await blend.click();
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await expect(blend).toBeFocused();
  await blend.click();
  await menu.waitFor();
  await page.mouse.click(1200, 800);
  await menu.waitFor({ state: 'detached' });
  await blend.click();
  await menu.waitFor();
  await page.setViewportSize({ width: 1400, height: 960 });
  await menu.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect.poll(() => handle.boundingBox().then((rect) => Math.round(rect.x))).toBe(Math.round(initial.x + 180));
  await blend.click();
  await menu.waitFor();
  await panel.evaluate((element) => element.dispatchEvent(new Event('scroll')));
  await menu.waitFor({ state: 'detached' });
  await expect(blend).toHaveAttribute('aria-expanded', 'false');
  const smooth = panel.getByRole('button', { name: 'Smooth color', exact: true });
  const nextSmooth = (await smooth.getAttribute('aria-pressed')) !== 'true';
  await smooth.click();
  await expect(smooth).toHaveAttribute('aria-pressed', String(nextSmooth));
  await page.waitForFunction((next) => window.paintState.document.linearBlending === next, nextSmooth);
  for (let i = 0; i < 17; i++) {
    await add.click();
    await page.waitForFunction((count) => window.paintState.document.layers.length === count, i + 3);
  }
  const list = panel.locator('[class*="layerList"]');
  const dimensions = await list.evaluate((e) => ({ client: e.clientHeight, scroll: e.scrollHeight }));
  assert.ok(dimensions.scroll > dimensions.client);
  const rows = await list.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const row = element.firstElementChild.getBoundingClientRect();
    return { listHeight: bounds.height, rowHeight: row.height, visible: Math.floor(bounds.height / row.height) };
  });
  assert.ok(rows.visible >= 5, `5×5 must show five complete rows: ${JSON.stringify(rows)}`);
  await page.screenshot({ path: `${output}/layers-window-five-rows.png` });
  console.log('PASS 5×5 list layout', rows);
  await writeFile(`${output}/layers-visible-rows.json`, JSON.stringify(rows, null, 2));
  const area = await list.boundingBox();
  const cdp = await context.newCDPSession(page);
  // Keep this swipe in the upper viewport; lower-edge CDP scrolling also fails on plain HTML in headless Chrome.
  const x = area.x + area.width / 2;
  const y = area.y + area.height - 8;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 12; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 7 }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(30);
  const scrollTop = await list.evaluate((e) => e.scrollTop);
  assert.ok(scrollTop > 30, `touch scrollTop=${scrollTop}`);
  await page.screenshot({ path: `${output}/layers-touch-scroll.png` });
  // Adding while the active row is offscreen must bring the new active row into this list's viewport.
  const previousCount = await page.evaluate(() => window.paintState.document.layers.length);
  await add.click();
  await page.waitForFunction((count) => window.paintState.document.layers.length === count + 1, previousCount);
  await expect
    .poll(() =>
      list.evaluate((element) => {
        const row = element.querySelector('[aria-current="true"]').parentElement.getBoundingClientRect();
        const bounds = element.getBoundingClientRect();
        return row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1;
      })
    )
    .toBe(true);
  await expect(panel.locator('img')).toHaveCount(await page.evaluate(() => window.paintState.document.layers.length));
  const thumbnails = await panel.locator('img').evaluateAll((images) => images.map((image) => image.src));
  await panel.locator('img').evaluateAll((images) =>
    images.forEach((image) => {
      image.dataset.retained = 'true';
    })
  );
  await enterEdit(page);
  assert.deepEqual(await panel.locator('img').evaluateAll((images) => images.map((image) => image.src)), thumbnails);
  await exitEdit(page);
  assert.equal(await panel.locator('img:not([data-retained])').count(), 0, 'Edit/Done preserves image nodes');
  assert.deepEqual(await panel.locator('img').evaluateAll((images) => images.map((image) => image.src)), thumbnails);
  await verifyPlateTouch(page, context, panel.locator('[data-part-kind="layers:list"]'));
  await enterEdit(page);
  await page
    .locator('div[data-editing]')
    .evaluate((element) => Promise.allSettled(element.getAnimations().map((animation) => animation.finished)));
  await expect(panelTwo.locator('[data-floating-grip]')).toBeVisible();
  const beforeEditDrag = await handle.boundingBox();
  await page.mouse.move(beforeEditDrag.x + 30, beforeEditDrag.y + 7);
  await page.mouse.down();
  await page.mouse.move(beforeEditDrag.x + 90, beforeEditDrag.y + 27, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(() => handle.boundingBox().then((rect) => Math.round(rect.x)))
    .toBe(Math.round(beforeEditDrag.x + 60));
  await expect(panel.locator('input[aria-label="Window name"]')).toHaveCount(0);
  await page.screenshot({ path: `${output}/floating-layers-edit.png` });
  await expect(page.getByRole('button', { name: 'Make folder', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Make window', exact: true })).toHaveCount(0);
  const box = page.getByRole('dialog', { name: 'Parts and Options' });
  await openParts(page);
  const layersKit = await catalogTile(box, 'Kit: Layers');
  const kitRect = await layersKit.boundingBox();
  await page.mouse.move(kitRect.x + kitRect.width / 2, kitRect.y + kitRect.height / 2);
  await page.mouse.down();
  await page.mouse.move(860, 80, { steps: 16 });
  await page.mouse.up();
  await box.waitFor({ state: 'detached' });
  const placedLayers = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('paint.lego')).board.panels.find(
      (panel) => panel.floating && !['layers-panel', 'layers-two-panel'].includes(panel.id)
    )
  );
  assert.ok(placedLayers && !placedLayers.owner && placedLayers.floating);
  const placedKit = page.locator(`[data-panel="${placedLayers.id}"]`);
  await expect(placedKit.locator('[data-floating-grip]')).toBeVisible();
  const kitPlacedRect = await placedKit.boundingBox();
  assert.ok(Math.abs(kitPlacedRect.x - 860) < 130, `Layers kit lands at the drop: ${JSON.stringify(kitPlacedRect)}`);
  await openParts(page);
  const windowTile = await catalogTile(box, 'Floating panel');
  const windowRect = await windowTile.boundingBox();
  await page.mouse.move(windowRect.x + windowRect.width / 2, windowRect.y + windowRect.height / 2);
  await page.mouse.down();
  await page.mouse.move(1000, 350, { steps: 16 });
  await page.mouse.up();
  const freeWindowId = await page.locator('[data-floating][data-empty]').getAttribute('data-panel');
  const freeWindow = page.locator(`[data-panel="${freeWindowId}"]`);
  await expect(freeWindow).toBeVisible();
  await expect(freeWindow).toContainText('Drop parts here');
  // Finish the box-to-board scale transition before comparing the two window frames.
  await page
    .locator('div[data-editing]')
    .evaluate((element) => Promise.allSettled(element.getAnimations().map((animation) => animation.finished)));
  const emptyGrip = await freeWindow.locator('[data-floating-grip]').boundingBox();
  await page.mouse.move(emptyGrip.x + 24, emptyGrip.y + 7);
  await page.mouse.down();
  await page.mouse.move(emptyGrip.x + 24, 750, { steps: 12 });
  await page.mouse.up();
  await page.screenshot({ path: `${output}/empty-floating-edit.png` });
  // A window accepts ordinary parts, and its cells keep the existing resize and transfer behavior.
  const addPart = panel.locator('[data-part]').filter({ has: page.locator('[data-part-kind="layer:add"]') });
  const addId = await addPart.getAttribute('data-part');
  const addRect = await addPart.boundingBox();
  const emptyRect = await freeWindow.boundingBox();
  await page.mouse.move(addRect.x + 22, addRect.y + 22);
  await page.mouse.down();
  await page.mouse.move(emptyRect.x + 24, emptyRect.y + 60, { steps: 12 });
  await page.mouse.up();
  await expect(freeWindow.locator(`[data-part="${addId}"]`)).toHaveCount(1);
  await expect(panel.locator('[data-part-kind="layer:add"]')).toHaveCount(0);
  await freeWindow.locator(`[data-part="${addId}"]`).click();
  const corner = freeWindow.getByLabel('Resize', { exact: true });
  const cornerRect = await corner.boundingBox();
  await page.mouse.move(cornerRect.x + cornerRect.width / 2, cornerRect.y + cornerRect.height / 2);
  await page.mouse.down();
  await page.mouse.move(cornerRect.x + cornerRect.width / 2 + 48, cornerRect.y + cornerRect.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          JSON.parse(localStorage.getItem('paint.lego'))
            .board.panels.flatMap((panel) => panel.parts)
            .find((part) => part.id === id)?.span.columns,
        addId
      )
    )
    .toBe(2);
  // Putting the part away leaves the empty window available for the next composition. (Dragging a plate's only part
  // carries the whole plate, so the part leaves through the selection bar.)
  await freeWindow.locator(`[data-part="${addId}"]`).click();
  await page.getByRole('button', { name: 'Put away', exact: true }).click();
  await expect(freeWindow.locator('[data-part]')).toHaveCount(0);
  await expect(freeWindow).toContainText('Drop parts here');
  await exitEdit(page);
  await expect(freeWindow).not.toContainText('Drop parts here');
  await freeWindow
    .locator('..')
    .evaluate((element) => Promise.allSettled(element.getAnimations().map((animation) => animation.finished)));
  assert.equal(Math.round((await freeWindow.boundingBox()).height), 14, 'empty Live plates show only the strip');
  await freeWindow.screenshot({ path: `${output}/empty-free-window-live.png` });
  await page.reload();
  await expect(panel.locator('[data-floating-grip]')).toBeVisible();
  await expect(freeWindow.locator('[data-floating-grip]')).toBeVisible();
  await page.waitForFunction(() => window.paintState?.document.layers.length);
  // Finish the initial thumbnail batch before measuring work produced by the next stroke.
  await expect(panel.locator('img')).toHaveCount(await page.evaluate(() => window.paintState.document.layers.length));
  const stroke = await page.locator('canvas[aria-label^="Drawing canvas."]').evaluate((canvas) => {
    const rect = canvas.getBoundingClientRect();
    for (let y = rect.bottom - 100; y >= rect.top + 100; y -= 40) {
      for (let x = rect.left + 80; x + 160 <= rect.right - 80; x += 40) {
        if (Array.from({ length: 21 }, (_, i) => document.elementFromPoint(x + i * 8, y) === canvas).every(Boolean)) {
          return { x, y };
        }
      }
    }

    throw new Error('No unobstructed drawing path beside the floating plates');
  });
  await page.evaluate(() => {
    window.paintEvents = [];
    window.paintCommands = [];
  });
  for (let i = 0; i <= 20; i++) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: i === 0 ? 'mousePressed' : 'mouseMoved',
      x: stroke.x + i * 8,
      y: stroke.y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
      pointerType: 'pen',
      force: 0.6
    });
    await page.waitForTimeout(10);
  }
  assert.ok(
    await page.evaluate(() => window.paintCommands.some((command) => command.type === 'begin')),
    'the pen starts a real stroke'
  );
  assert.equal(await page.evaluate(() => window.paintEvents.length), 0, 'thumbnails stay idle throughout a stroke');
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: stroke.x + 160,
    y: stroke.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
    pointerType: 'pen'
  });
  await page.waitForFunction(() => window.paintEvents.length > 0);
  console.log('PASS live layer thumbnails arrive after, never during, a stroke');
  console.log(
    'PASS floating plates: Live/Edit grip drag, box Layers/Floating panel, v3 migration, part transfer/resize, empty retention, folder dismissal and persistence'
  );
  console.log(
    'PASS ordinary Layers parts: list/reorder/visibility, opacity one undo, blend menu, smooth color and touch scroll'
  );
  await cdp.detach();
}

/** Existing variants retain their layer selection, visibility and blend controls. */
async function verifyOtherVariants(page, url, output) {
  for (const id of ['desktop', 'zen', 'procreate']) {
    await page.goto(`${url}/variants.html#${id}`);
    await page.waitForFunction(() => window.paintState?.document.layers.length, undefined, { timeout: 60000 });
    if (id === 'zen') {
      await page
        .getByRole('button', { name: 'Tools · drag to move · hold, then drag for size and opacity', exact: true })
        .click();
      await page.getByRole('button', { name: 'Layers and export', exact: true }).click();
    }

    if (id === 'procreate') {
      await page.getByRole('button', { name: 'Layers', exact: true }).click();
    }

    const initial = await page.evaluate(() => window.paintState.document.layers.length);
    await page
      .getByRole('button', { name: id === 'desktop' || id === 'zen' ? 'New layer' : 'Add layer', exact: true })
      .click();
    await page.waitForFunction((n) => window.paintState.document.layers.length === n + 1, initial);
    const name = await page.evaluate(
      () => window.paintState.document.layers.find((l) => l.id === window.paintState.document.activeId).name
    );
    const eye = page.getByRole('checkbox', { name: `Show ${name}`, exact: true });
    await eye.click();
    await page.waitForFunction(
      () =>
        window.paintState.document.layers.find((l) => l.id === window.paintState.document.activeId).visible === false
    );

    if (id === 'desktop') {
      await page.getByRole('combobox', { name: 'Blend mode', exact: true }).selectOption('multiply');
    }

    if (id === 'procreate') {
      await page.getByRole('button', { name: 'Blend mode and opacity: Normal, 100 %', exact: true }).first().click();
      await page.getByRole('radio', { name: 'Multiply', exact: true }).click();
    }

    await page.waitForTimeout(200);
    await page.screenshot({ path: `${output}/layers-${id}.png` });
    console.log('PASS variant layer panel', id);
  }
}

/** A jittery press on a live plate must not yield to browser pan or zoom. */
async function verifyPlateTouch(page, context, panel) {
  const plate = panel.locator('xpath=ancestor::*[contains(@class,"panel")][1]');
  assert.equal(await plate.evaluate((element) => getComputedStyle(element).touchAction), 'none');
  await page.evaluate(() => {
    window.plateTouch = { cancelled: 0, released: 0, x: scrollX, y: scrollY, scale: visualViewport.scale };
    document.addEventListener('pointercancel', () => window.plateTouch.cancelled++, { once: true });
    document.addEventListener('pointerup', () => window.plateTouch.released++, { once: true });
  });
  const rect = await plate.boundingBox();
  const cdp = await context.newCDPSession(page);
  const x = rect.x + rect.width - 3;
  const y = rect.y + rect.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (const offset of [3, -4, 6, -5, 2]) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + offset }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const result = await page.evaluate(() => ({
    ...window.plateTouch,
    afterX: scrollX,
    afterY: scrollY,
    afterScale: visualViewport.scale
  }));
  assert.equal(result.cancelled, 0);
  assert.equal(result.released, 1);
  assert.equal(result.afterX, result.x);
  assert.equal(result.afterY, result.y);
  assert.equal(result.afterScale, result.scale);
  await cdp.detach();
  console.log('PASS live plate jitter keeps pointer ownership and page position/scale', result);
}

/** Compares isolated, identically seeded layer panels against the read-only master checkout. */
async function compareVariantPanels(browser, url, masterUrl, output) {
  for (const id of ['desktop', 'zen', 'procreate', 'studio']) {
    const shots = [];
    for (const [label, origin] of [
      ['round2', url],
      ['master', masterUrl]
    ]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      try {
        const page = await context.newPage();
        await page.goto(`${origin}/variants.html#${id}`);
        await page
          .getByRole('button', {
            name:
              id === 'desktop'
                ? 'New layer'
                : id === 'zen'
                  ? 'Tools · drag to move · hold, then drag for size and opacity'
                  : 'Layers',
            exact: true
          })
          .waitFor({ timeout: 60000 });
        let panel;
        if (id === 'desktop') {
          panel = page.getByRole('listbox', { name: 'Layers', exact: true }).locator('..');
        } else if (id === 'zen') {
          await page
            .getByRole('button', { name: 'Tools · drag to move · hold, then drag for size and opacity', exact: true })
            .click();
          await page.getByRole('button', { name: 'Layers and export', exact: true }).click();
          panel = page.getByRole('dialog');
        } else {
          await page.getByRole('button', { name: 'Layers', exact: true }).click();
          panel =
            id === 'studio' ? page.locator('.paint-layers') : page.getByRole('dialog', { name: 'Layers', exact: true });
        }
        const add = page.getByRole('button', {
          name: ['desktop', 'zen'].includes(id) ? 'New layer' : 'Add layer',
          exact: true
        });
        await add.waitFor();
        await page.waitForFunction(
          (label) => !document.querySelector(`[aria-label="${label}"]`)?.disabled,
          ['desktop', 'zen'].includes(id) ? 'New layer' : 'Add layer'
        );
        await add.click();
        await page
          .getByRole(id === 'studio' ? 'button' : 'checkbox', {
            name: id === 'studio' ? 'Hide Layer 2' : 'Show Layer 2',
            exact: true
          })
          .waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(350);
        await page.mouse.move(1400, 900);
        shots.push(await panel.screenshot({ path: `${output}/compare-${id}-${label}.png`, animations: 'disabled' }));
        if (id === 'studio') {
          await page.getByRole('button', { name: 'Layer blend mode', exact: true }).click();
          const menu = page.getByRole('listbox', { name: 'Layer blend modes' });
          await menu.waitFor();
          assert.equal(await menu.evaluate((element) => getComputedStyle(element).width), '220px');
          await menu.screenshot({ path: `${output}/compare-studio-blend-${label}.png` });
        }
      } finally {
        await context.close();
      }
    }
    assert.ok(shots[0].equals(shots[1]), `${id} layer panel must be pixel-identical to master`);
    console.log('PASS pixel-identical layer panel vs master 52a28f3f', id);
  }
}

/** Labels identify the tool while off, with a single mode readout and touch-sized chooser, at the sizes that hold them. */
async function verifySymmetrySizes(page, url, output) {
  const spans = [
    { columns: 1, rows: 1 },
    { columns: 3, rows: 1 },
    { columns: 3, rows: 2 }
  ];
  await page.evaluate((spans) => {
    localStorage.setItem('paint.lego.workspaces', JSON.stringify({ version: 1, active: 'custom' }));
    localStorage.setItem(
      'paint.lego',
      JSON.stringify({
        version: 2,
        board: {
          panels: [
            {
              id: 'symmetry-sizes',
              at: { x: 0.1, y: 0.1 },
              parts: spans.map((span, i) => ({
                id: `symmetry-${i}`,
                kind: 'action:symmetry',
                cell: { column: i * 4, row: 0 },
                span
              }))
            }
          ]
        }
      })
    );
  }, spans);
  await page.reload();
  const chooser = page
    .locator('[data-part="symmetry-2"]')
    .getByRole('combobox', { name: 'Paint symmetry mode', exact: true });
  await expect(chooser).toHaveCount(1);
  // Enabled follows canUpdateSymmetry, after restoration and startup brush preparation.
  await page.waitForFunction(() => !document.querySelector('[data-part="symmetry-2"] select')?.disabled);
  await chooser.selectOption('off');
  const buttons = page.locator('[data-part] [data-mode="live"]').getByRole('button', { name: 'Symmetry', exact: true });
  await expect(buttons).toHaveCount(spans.length);
  await expect(chooser).toHaveValue('off');
  for (const button of await buttons.all()) {
    await expect(button).toHaveAttribute('aria-pressed', 'false');
  }
  await page.waitForFunction(() =>
    window.paintCommands.some(
      (command) => command.type === 'feature' && command.feature === 'symmetry' && command.command.mode === 'off'
    )
  );
  for (const [i, span] of spans.entries()) {
    const part = page.locator(`[data-part="symmetry-${i}"]`);
    const button = part.getByRole('button', { name: 'Symmetry', exact: true });
    assert.equal(await button.innerText(), span.columns === 1 ? '' : 'Symmetry');
    assert.equal(await button.getAttribute('aria-pressed'), 'false');
    await part.screenshot({ path: `${output}/symmetry-${span.columns}x${span.rows}-off.png` });
  }
  await chooser.selectOption('horizontal');
  await expect(page.locator('[data-part="symmetry-1"] button')).toHaveText('Horizontal');
  assert.equal(await page.locator('[data-part="symmetry-1"] button').innerText(), 'Horizontal');
  assert.equal(await page.locator('[data-part="symmetry-2"] button').innerText(), 'Symmetry');
  await page.screenshot({ path: `${output}/symmetry-sizes-active.png` });
  console.log('PASS symmetry labels at 1×1, 3×1, 3×2');
}
