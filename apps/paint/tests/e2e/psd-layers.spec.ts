import { readPsdLayers } from '@app-game/psd';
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
  const opened = await openPsd(await exportPsd(paint));
  if (!opened.ok) {
    throw new Error(opened.error.message);
  }

  const merged = opened.value.merged();
  if (!merged.ok) {
    throw new Error(merged.error.message);
  }

  let beyond = 0;
  for (let index = 0; index < expected.length; index++) {
    beyond += Number(Math.abs(expected[index]! - merged.value.pixels[index]!) > 4);
  }

  expect(beyond / expected.length).toBeLessThan(0.01);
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
  await page.getByRole('button', { name: 'Adjust', exact: true }).click();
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

async function openFileMenu(page: PaintPage['page']) {
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'File', exact: true }).click();
}

/** Opens a sample through the File menu's own file field. */
async function open(paint: PaintPage, name: string) {
  const { page } = paint;
  await openFileMenu(page);
  await page.locator('input[type="file"][accept*="psd"]').setInputFiles(sample(name));
  const count = (await readPsdLayers(await readFile(sample(name)))).nodes.length;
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
