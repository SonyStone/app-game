import { newAdjustmentSettings, type AdjustmentSettings } from '@app-game/paint-core/adjustments';
import { PNG } from 'pngjs';
import { expect, test, type PaintPage } from './support/fixtures';

test('switching workspaces, menus and tools over and over leaves nothing behind', async ({ paint }) => {
  test.setTimeout(180_000);
  const { page } = paint;
  await paint.goto();
  const client = await page.context().newCDPSession(page);
  await client.send('Performance.enable');
  const dispatch = (id: string, params?: unknown) =>
    page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
  const round = async () => {
    for (const id of ['procreate', 'photoshop', 'custom'] as const) {
      await dispatch('workspace.switch', { id });
      await page.mouse.move(560, 360);
      await page.keyboard.press('Tab');
      await page.mouse.click(560, 360, { button: 'right' });
      await expect(page.locator('[data-pen-menu]')).toBeVisible();
      await page.locator('[data-part="pen-layers"]').getByRole('button').first().click();
      await expect(page.locator('[data-panel="pen-layers-panel"]')).toBeVisible();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.mouse.click(560, 360, { button: 'right' });
      await page.locator('[data-part="pen-brushes"]').getByRole('button').click();
      await expect(page.getByRole('listbox')).toBeVisible();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Tab');
      await page.mouse.move(500, 300);
      await page.mouse.down();
      await page.mouse.move(620, 330, { steps: 4 });
      await page.mouse.up();
      await dispatch('layer.add');
      await dispatch('layer.delete');
    }

    await paint.waitSettled({ persisted: false });
  };
  const held = async () => {
    await client.send('HeapProfiler.collectGarbage');
    const { metrics } = await client.send('Performance.getMetrics');
    const of = (name: string) => metrics.find((metric) => metric.name === name)!.value;
    return { nodes: of('Nodes'), listeners: of('JSEventListeners') };
  };

  // The first rounds load what stays: images of strokes, lazy modules, the caches of the previews.
  await round();
  await round();
  const before = await held();
  for (let count = 0; count < 5; count += 1) {
    await round();
  }

  const after = await held();
  console.info(`[long session] ${JSON.stringify({ before, after })}`);
  expect(after.nodes).toBeLessThan(before.nodes * 1.15 + 200);
  expect(after.listeners).toBeLessThan(before.listeners * 1.15 + 50);
  await paint.assertNoUnexpectedErrors();
});

test('a drawing with folders, masks, clips, adjustments and a framed picture comes back as it was', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const dispatch = async (id: string, params?: unknown) => {
    const outcome = await page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
    await paint.waitSettled({ persisted: false });
    return outcome;
  };
  const stroke = async (y: number, color: string) => {
    await dispatch('color.set', { color });
    await page.mouse.move(420, y);
    await page.mouse.down();
    await page.mouse.move(680, y + 10, { steps: 6 });
    await page.mouse.up();
    await paint.waitSettled({ persisted: false });
  };

  await stroke(300, '#c04030');
  await dispatch('layer.action', {
    type: 'add-adjustment', clipping: true,
    settings: { ...newAdjustmentSettings('hueSaturation'), master: [90, 10, 0] } as AdjustmentSettings
  });
  await dispatch('layer.addMask');
  await dispatch('layer.add');
  await dispatch('layer.toggleClip');
  await stroke(305, '#3050c0');
  await dispatch('layer.addGroup');
  await dispatch('layer.setOpacity', { opacity: 0.6 });
  await dispatch('layer.add');
  await stroke(420, '#20a060');
  await dispatch('layer.addMask');
  await dispatch('layer.action', {
    type: 'update-mask', patch: { inverted: true, linked: false },
    id: (await page.evaluate(() => window.__paintDebug!.getState())).activeId
  });
  const picture = new PNG({ width: 320, height: 200 });
  picture.data.fill(200);
  const screenshot = PNG.sync.write(picture);
  const opened = await page.evaluate((base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    return window.__paintDebug!.dispatch('file.openPicture', { file: new File([bytes], 'Shot.png', { type: 'image/png' }) });
  }, screenshot.toString('base64'));
  expect(opened).toMatchObject({ status: 'committed' });
  const bar = page.getByRole('toolbar', { name: 'Picture' });
  await expect(bar).toBeVisible();
  await paint.waitSettled();

  const shape = () =>
    page.evaluate(async () => {
      const debug = window.__paintDebug!;
      await debug.waitSettled();
      const { layers, activeId } = debug.getState();
      return {
        hash: await debug.getDocumentHash(),
        layers: layers.map(({ name, kind, visible, opacity, blend, hasMask }) => ({ name, kind, visible, opacity, blend, hasMask })),
        active: layers.findIndex(({ id }) => id === activeId)
      };
    });
  const before = await shape();
  expect(before.layers.map(({ name }) => name)).toContain('Hue/Saturation');

  await page.reload();
  await paint.waitSettled();
  expect(await shape()).toEqual(before);
  await expect(bar).toBeVisible();

  // The same out of a file, in a browser that never saw the drawing.
  const file = await page.evaluate(() => window.__paintDebug!.exportPaintFile());
  const other: PaintPage = await paint.newIsolatedPage();
  await other.goto();
  await other.page.evaluate((base64) => window.__paintDebug!.loadPaintFile(base64), file);
  await other.waitSettled();
  expect(await other.page.evaluate(() => window.__paintDebug!.getDocumentHash())).toBe(before.hash);
  await expect(other.page.getByRole('toolbar', { name: 'Picture' })).toBeVisible();

  // And after everything is undone and made again.
  await page.evaluate(async () => {
    const debug = window.__paintDebug!;
    let steps = 0;
    while (debug.getState().canUndo) {
      await debug.dispatch('history.undo');
      steps += 1;
    }

    while (steps--) {
      await debug.dispatch('history.redo');
    }
  });
  expect((await shape()).hash).toBe(before.hash);
});

test('the storage keeps no more overviews than the drawing and its recent past need', async ({ paint }) => {
  test.setTimeout(120_000);
  const { page } = paint;
  await paint.goto();
  /** Stored overviews, and how many of them are made of nothing the storage still has. */
  const stored = () =>
    page.evaluate(async () => {
      const read = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const db = await read(indexedDB.open('paint-studio'));
      const store = (name: string) => db.transaction(name).objectStore(name);
      const [keys, records, tiles] = await Promise.all([
        read(store('overviewIndex').getAllKeys()),
        read(store('overviewIndex').getAll()) as Promise<{ parts?: string[] }[]>,
        read(store('tiles').getAllKeys())
      ]);
      db.close();
      const known = new Set([...keys, ...tiles].map(String));
      return {
        overviews: keys.length,
        tiles: tiles.length,
        orphans: records.filter(({ parts }) => !parts?.every((part) => known.has(part))).length
      };
    });

  for (let count = 0; count < 24; count += 1) {
    const y = 220 + (count % 12) * 30;
    await page.mouse.move(420, y);
    await page.mouse.down();
    await page.mouse.move(760, y + 20, { steps: 5 });
    await page.mouse.up();
    await paint.waitSettled({ persisted: count % 6 === 5 });
  }

  const drawn = await stored();
  const hash = () => page.evaluate(() => window.__paintDebug!.getDocumentHash());
  const drawing = await hash();

  // What earlier versions left behind: overviews that do not tell what they were made of.
  await page.evaluate(async () => {
    const opening = indexedDB.open('paint-studio');
    await new Promise((resolve) => (opening.onsuccess = resolve));
    const tx = opening.result.transaction(['overviews', 'overviewIndex'], 'readwrite');
    for (let index = 0; index < 500; index += 1) {
      tx.objectStore('overviews').put(new Uint8Array(64), `left-behind-${index}`);
      tx.objectStore('overviewIndex').put({ bytes: 64, touched: index }, `left-behind-${index}`);
    }

    await new Promise((resolve) => (tx.oncomplete = resolve));
    opening.result.close();
  });

  // The next session has no undo history, and its first saved edit collects both.
  await page.reload();
  await paint.waitSettled();
  expect(await hash()).toBe(drawing);
  await page.mouse.move(420, 600);
  await page.mouse.down();
  await page.mouse.move(500, 610, { steps: 3 });
  await page.mouse.up();
  await paint.waitSettled();
  const edited = await hash();
  await expect.poll(async () => (await stored()).orphans, { timeout: 30_000 }).toBe(0);
  const kept = await stored();
  console.info(`[overviews] ${JSON.stringify({ drawn, kept })}`);
  expect(kept.tiles).toBeLessThan(drawn.tiles);
  expect(kept.overviews).toBeLessThan(drawn.overviews / 2);

  await page.reload();
  await paint.waitSettled();
  expect(await hash()).toBe(edited);
  await paint.assertNoUnexpectedErrors();
});

test('deep undo, redo and reloads show the drawing right while its overviews are collected', async ({ paint }) => {
  test.setTimeout(120_000);
  const { page } = paint;
  await paint.goto();
  const dispatch = (id: string, params?: unknown) =>
    page.evaluate(([id, params]) => window.__paintDebug!.dispatch(id as string, params), [id, params] as const);
  /** The picture from far away, which overviews make, and what it holds. */
  const far = async () => {
    await dispatch('camera.navigate', { x: 0, y: 0, zoom: 0.05, angle: 0, mirrored: false });
    await paint.waitSettled({ persisted: false });
    const shown = await page.evaluate(async () => (await window.__paintDebug!.readComposedPixels()).data);
    await dispatch('camera.navigate', { x: 0, y: 0, zoom: 1, angle: 0, mirrored: false });
    return { shown, hash: await page.evaluate(() => window.__paintDebug!.getDocumentHash()) };
  };
  const states: Awaited<ReturnType<typeof far>>[] = [];

  await dispatch('brush.setSize', { size: 90 });
  for (let count = 0; count < 16; count += 1) {
    const y = 160 + (count % 8) * 55;
    await page.mouse.move(420, y);
    await page.mouse.down();
    await page.mouse.move(800, y + 30, { steps: 4 });
    await page.mouse.up();
    await paint.waitSettled({ persisted: count % 5 === 4 });
    states.push(await far());
  }

  const at = async (index: number) => {
    await paint.waitSettled({ persisted: true });
    expect(await far()).toEqual(states[index]);
  };
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press('ControlOrMeta+z');
  }

  await at(3);
  // Long enough for the collection after the save.
  await page.waitForFunction((from) => performance.now() - from > 7000, await page.evaluate(() => performance.now()));
  await at(3);
  for (let step = 0; step < 9; step += 1) {
    await page.keyboard.press('ControlOrMeta+Shift+z');
  }

  await at(12);
  await page.reload();
  await at(12);
  await paint.assertNoUnexpectedErrors();
});
