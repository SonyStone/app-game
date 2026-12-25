import { decoratePsdLayers, readPsdLayers, writePsd, type PsdLayer, type PsdLayerEffect } from '@app-game/psd';
import { openPsd } from '@app-game/psd/viewer';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type PaintPage } from './support/fixtures';

const sample = (name: string) =>
  fileURLToPath(new URL(`../../../../packages/psd/test/examples/${name}`, import.meta.url));

test('a Photoshop document opens as it looks, says what is missing, and saves with everything in it', async ({
  paint
}, testInfo) => {
  const { page } = paint;
  await paint.goto('worker');
  await open(paint, 'type-with-layer-styles.psd');
  const original = await readPsdLayers(await readFile(sample('type-with-layer-styles.psd')));

  // The layers with effects are named once, and nowhere else until one of them is asked about.
  const notice = page.getByRole('status').filter({ hasText: 'A saved PSD keeps them' });
  await expect(notice).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('opened.png') });
  await page.getByLabel('Photoshop document').getByLabel('Close').click();
  await expect(notice).toHaveCount(0);

  const text = original.nodes.find(({ content }) => content === 'text')!;
  await page.locator('[data-layer-tile]').filter({ hasText: text.name }).first().click({ button: 'right' });
  await page.getByRole('button', { name: 'Open Photoshop' }).click();
  await expect(page.getByRole('dialog').getByText('It stays editable in a saved PSD')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('details.png') });
  await page.getByRole('button', { name: '‹ Back' }).click();
  await page.getByRole('button', { name: 'Open blend modes' }).click();
  await page.screenshot({ path: testInfo.outputPath('blending.png') });
  await page.getByRole('button', { name: 'All modes' }).click();
  await expect(page.getByRole('option')).toHaveCount(27);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // The document survives a reload with its Photoshop data, which the export proves.
  await page.reload();
  await paint.waitSettled();
  const saved = await readPsdLayers(await exportPsd(paint));
  const facts = ({ nodes }: typeof saved) =>
    nodes.map(({ name, content, effects, blend, opacity }) => ({ name, content, effects, blend, opacity }));
  expect(facts(saved)).toEqual(facts(original));
  await paint.assertNoUnexpectedErrors();
});

test('adjustments recolor the canvas on the GPU as Photoshop does, and the exported picture shows them', async ({
  paint
}, testInfo) => {
  await paint.goto('worker');
  await open(paint, 'adjustment-stack.psd');
  await paint.page.screenshot({ path: testInfo.outputPath('adjustments.png') });
  const expected = await layersOf(await readFile(sample('adjustment-stack.psd')));
  expect(share(expected, await pictureOf(await exportPsd(paint)))).toBeLessThan(0.01);
  await paint.assertNoUnexpectedErrors();
});

test('Curves put on a layer show while they are dragged, undo as one step and save as Curves', async ({
  paint
}, testInfo) => {
  const { page } = paint;
  await paint.goto('worker');
  await open(paint, 'adjustment-stack.psd');
  const center = () =>
    page.evaluate(async () => {
      const { data } = await window.__paintDebug!.readPresentedPixels();
      return data;
    });
  const before = await paint.waitSettled();
  await page.locator('[data-layer-tile]').filter({ hasText: 'Background' }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Effects', exact: true }).click();
  await page.getByRole('button', { name: 'Curves', exact: true }).click();

  // The popover goes on to the new layer, clipped to the one it adjusts.
  const graph = page.getByRole('group', { name: 'Tone curve' });
  await expect(graph).toBeVisible();
  await paint.waitSettled();
  const untouched = await center();
  const box = (await graph.boundingBox())!;
  const at = (input: number, output: number) => [box.x + box.width * input, box.y + box.height * (1 - output)] as const;
  await page.mouse.move(...at(0.5, 0.5));
  await page.mouse.down();
  await page.mouse.move(...at(0.5, 0.35), { steps: 4 });
  await page.mouse.move(...at(0.5, 0.2), { steps: 4 });
  await expect.poll(center).not.toBe(untouched);
  await page.screenshot({ path: testInfo.outputPath('curves.png') });
  expect(await page.evaluate(() => window.__paintDebug!.getState().layers.length)).toBe(before.layers.length + 1);
  await page.mouse.up();
  await paint.waitSettled();
  await expect(page.getByRole('button', { name: /^Point/ })).toHaveCount(3);

  const saved = await readPsdLayers(await exportPsd(paint));
  const curves = saved.nodes[1]!;
  expect(curves).toMatchObject({ name: 'Curves', content: 'adjustment', clipping: true, settings: { kind: 'curves' } });
  await page.keyboard.press('Escape');
  // Escape also cancels the canvas tool, and shortcuts pressed while that runs are refused.
  await expect(page.getByRole('dialog', { name: 'Parts and Options' })).toHaveCount(0);
  await paint.waitSettled();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(center).toBe(untouched);
  await paint.assertNoUnexpectedErrors();
});

test('layer effects show as Photoshop draws them, follow a new stroke, and stay effects in a saved PSD', async ({
  paint
}, testInfo) => {
  const { page } = paint;
  const file = await styledDocument();
  await paint.goto('worker');
  await open(paint, { name: 'styled.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from(file) });
  await page.screenshot({ path: testInfo.outputPath('effects.png') });
  const opened = await exportPsd(paint);
  expect(share(await layersOf(file), await pictureOf(opened))).toBeLessThan(0.01);

  const size = page.viewportSize()!;
  await page.locator('[data-layer-tile]').filter({ hasText: 'Styled' }).first().click();
  await page.mouse.move(size.width * 0.35, size.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(size.width * 0.5, size.height * 0.35, { steps: 12 });
  await page.mouse.up();
  await paint.waitSettled();
  await page.screenshot({ path: testInfo.outputPath('drawn.png') });

  const drawn = await exportPsd(paint);
  expect(share(await pictureOf(opened), await pictureOf(drawn))).toBeGreaterThan(0.005);
  expect(share(await layersOf(drawn), await pictureOf(drawn))).toBeLessThan(0.01);
  const effects = async (bytes: Uint8Array) => (await readPsdLayers(bytes)).nodes.map((node) => node.drawnEffects);
  expect(await effects(drawn)).toEqual(await effects(file));
  await paint.assertNoUnexpectedErrors();
});

test('a copy stamped while transforming has the effects of the layer it came from', async ({ paint }, testInfo) => {
  const { page } = paint;
  const file = await styledDocument();
  await paint.goto('worker');
  await open(paint, { name: 'styled.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from(file) });
  await page.locator('[data-layer-tile]').filter({ hasText: 'Styled' }).first().click();
  await page.keyboard.press('ControlOrMeta+t');
  const box = page.getByLabel('Transform box');
  await expect(box).toBeVisible();
  const bar = page.getByRole('toolbar', { name: 'Transform actions' });
  await bar.getByRole('button', { name: 'Stamp a copy' }).click();
  const body = (await box.locator('polygon').boundingBox())!;
  const from = { x: body.x + body.width / 2, y: body.y + body.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + body.width, from.y, { steps: 8 });
  await page.mouse.up();
  await bar.getByRole('button', { name: 'Done', exact: true }).click();
  await paint.waitSettled();
  await page.screenshot({ path: testInfo.outputPath('stamped.png') });

  const stamped = await exportPsd(paint);
  const { nodes } = await readPsdLayers(stamped);
  expect(nodes.map(({ name }) => name)).toEqual(['Paper', 'Styled', 'Styled copy']);
  expect(nodes[2]!.drawnEffects).toEqual(nodes[1]!.drawnEffects);
  expect(nodes[2]!.drawnEffects).toHaveLength(2);
  expect(share(await layersOf(stamped), await pictureOf(stamped))).toBeLessThan(0.01);
  await paint.assertNoUnexpectedErrors();
});

test('effects added in Paint show while they are changed, undo step by step and save as Photoshop effects', async ({
  paint
}, testInfo) => {
  const { page } = paint;
  await paint.goto('worker');
  await paint.waitSettled();
  const size = page.viewportSize()!;
  await page.mouse.move(size.width * 0.35, size.height * 0.4);
  await page.mouse.down();
  await page.mouse.move(size.width * 0.5, size.height * 0.5, { steps: 12 });
  await page.mouse.move(size.width * 0.55, size.height * 0.35, { steps: 12 });
  await page.mouse.up();
  await paint.waitSettled();
  const pixels = () => page.evaluate(async () => (await window.__paintDebug!.readPresentedPixels()).data);
  const plain = await pixels();

  await page.locator('[data-layer-tile]').first().click({ button: 'right' });
  await page.getByRole('button', { name: 'Effects', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('effects-page.png') });
  await page.getByRole('button', { name: '+ Drop Shadow' }).click();
  await paint.waitSettled();
  const added = await pixels();
  expect(added).not.toBe(plain);

  // The canvas follows the drag, which is one undo step.
  const slider = page.getByRole('slider', { name: 'Distance' });
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2, { steps: 5 });
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 5 });
  await expect.poll(pixels).not.toBe(added);
  await page.screenshot({ path: testInfo.outputPath('shadow-page.png') });
  await page.mouse.up();
  await paint.waitSettled();

  await page.getByRole('button', { name: 'Effects', exact: true }).click();
  await page.getByRole('button', { name: '+ Stroke' }).click();
  await page.getByRole('button', { name: 'Effects', exact: true }).click();
  await page.getByRole('button', { name: 'Hide Drop Shadow' }).click();
  await paint.waitSettled();
  await page.screenshot({ path: testInfo.outputPath('list.png') });

  const [layer] = (await readPsdLayers(await exportPsd(paint))).nodes;
  expect(layer!.drawnEffects).toMatchObject([
    { kind: 'dropShadow', distance: 50, hidden: true },
    { kind: 'stroke', position: 'outside', size: 4 }
  ]);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Parts and Options' })).toHaveCount(0);
  await paint.waitSettled();
  // Hiding, the stroke, the drag and the shadow.
  for (let step = 0; step < 4; step++) {
    await page.keyboard.press('ControlOrMeta+z');
    await paint.waitSettled();
  }

  await expect.poll(pixels).toBe(plain);
  await paint.assertNoUnexpectedErrors();
});

/** A white canvas with a round layer that has a shadow and an outline, on tile borders. */
async function styledDocument() {
  const width = 600;
  const height = 400;
  const layer = (name: string, color: (x: number, y: number) => number[]): PsdLayer => {
    const pixels = new Uint8Array(width * height * 4);
    for (let index = 0; index < width * height; index++) {
      pixels.set(color(index % width, Math.floor(index / width)), index * 4);
    }

    return {
      name,
      left: 0,
      top: 0,
      width,
      height,
      pixels,
      opacity: 1,
      visible: true,
      blend: 'normal',
      clipping: false,
      transparencyLocked: false
    };
  };
  const flat = await writePsd(
    {
      width,
      height,
      layers: [
        layer('Paper', () => [240, 236, 228, 255]),
        layer('Styled', (x, y) => [230, 150, 60, Math.max(0, Math.min(255, (90 - Math.hypot(x - 256, y - 256)) * 60))])
      ]
    },
    new Uint8Array(width * height * 4)
  );
  const common = { opacity: 1, color: [40, 30, 90] as [number, number, number] };
  const shadow = { angle: 120, globalLight: false, distance: 18, spread: 0, size: 24, noise: 0, smoothContour: false };
  const effects: PsdLayerEffect[] = [
    { ...common, ...shadow, kind: 'dropShadow', blend: 'multiply', opacity: 0.6, knockedOut: true },
    { ...common, kind: 'stroke', blend: 'normal', position: 'outside', size: 4, replaces: true }
  ];
  return decoratePsdLayers(flat, [{}, { effects }], undefined, false);
}

async function openFileMenu(page: PaintPage['page']) {
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'File', exact: true }).click();
}

/** Opens a sample, or a file of its own, through the File menu's file field. */
async function open(paint: PaintPage, file: string | { name: string; mimeType: string; buffer: Buffer }) {
  const { page } = paint;
  await openFileMenu(page);
  await page.locator('input[type="file"][accept*="psd"]').setInputFiles(typeof file === 'string' ? sample(file) : file);
  const bytes = typeof file === 'string' ? await readFile(sample(file)) : file.buffer;
  const count = (await readPsdLayers(bytes)).nodes.length;
  await expect.poll(async () => page.evaluate(() => window.__paintDebug!.getState().layers.length)).toBe(count);
  await paint.waitSettled();
}

async function exportPsd(paint: PaintPage): Promise<Uint8Array> {
  const { page } = paint;
  await openFileMenu(page);
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export layers' }).click();
  return readFile(await (await download).path());
}

/** The flattened picture a PSD holds for programs that do not composite its layers. */
async function pictureOf(bytes: Uint8Array): Promise<Uint8Array> {
  const opened = await openPsd(bytes);
  if (!opened.ok) {
    throw new Error(opened.error.message);
  }

  const merged = opened.value.merged();
  if (!merged.ok) {
    throw new Error(merged.error.message);
  }

  return merged.value.pixels;
}

/** The share of values that differ by more than 4 levels. */
function share(a: Uint8Array, b: Uint8Array) {
  expect(a.length).toBe(b.length);
  return a.reduce((count, value, index) => count + Number(Math.abs(value - b[index]!) > 4), 0) / a.length;
}

/** The document's layers as the codec composites them. */
async function layersOf(bytes: Uint8Array): Promise<Uint8Array> {
  const opened = await openPsd(bytes);
  if (!opened.ok) {
    throw new Error(opened.error.message);
  }

  const { width, height } = opened.value.info;
  const result = opened.value.renderRegion(
    { left: 0, top: 0, width, height },
    {
      linearBlending: false,
      approximate: true,
      textGamma: 1.45,
      vectorPaths: false,
      typeLayers: false,
      smartObjects: null
    }
  );
  if (!result.ok) {
    throw new Error(result.error.message);
  }

  return result.value.pixels;
}
