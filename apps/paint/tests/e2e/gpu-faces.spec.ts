import type { Locator, Page } from '@playwright/test';
import { settingsKeys, settingsStorageName } from '../../src/shared/settings/settingsStore';
import { expect, test } from './support/fixtures';

test.use({ viewport: { width: 960, height: 720 }, deviceScaleFactor: 1 });

for (const engine of ['worker', 'main'] as const) {
  for (const mode of ['gpu-canvas', 'gpu-overlay'] as const) {
    test(`${mode} presents swatch and live overview with the ${engine} engine`, async ({ paint }) => {
      const { page } = paint;
      await seedWorkspace(page);

      expect((await paint.goto(engine)).executionMode).toBe(engine);
      await page.evaluate(() => window.__paintDebug!.clearTrace());
      expect(await page.evaluate(() => window.__paintDebug!.dispatch('color.set', { color: '#d03060' })))
        .toMatchObject({ status: 'committed', requestId: expect.any(String) });
      await setFaceMode(page, mode);
      await expect(page.locator('canvas[data-gpu-faces]')).toHaveCount(mode === 'gpu-canvas' ? 2 : 1);

      const swatch = page.locator('[data-gpu-face="studio.swatch"]');
      const overview = page.locator('[data-gpu-face="studio.overview"]');
      // The source color is blended with the recipe's 0.25-to-1.0 horizontal ramp.
      await expect.poll(async () => {
        const { left, right } = await readFace(page, swatch);
        return { left: checkPixel(left, [68, 16, 31]), right: checkPixel(right, [192, 44, 89]) };
      }).toEqual({ left: 'match', right: 'match' });

      await expect.poll(async () => (await readFace(page, overview)).paper).toBe(true);
      expect((await readFace(page, overview)).ink).toBe(0);
      const drawing = await page.getByLabel(/^Drawing canvas/).boundingBox();
      expect(drawing).not.toBeNull();
      const { x, y, width, height } = drawing!;
      // Wait for visible ink with the button still down, before the engine commits a document revision.
      await page.mouse.move(x + width * 0.6, y + height * 0.6);
      await page.mouse.down();
      try {
        await page.mouse.move(x + width * 0.85, y + height * 0.75, { steps: 12 });
        await expect.poll(async () => (await readFace(page, overview)).ink).toBeGreaterThan(0);
      } finally {
        await page.mouse.up();
      }

      await paint.waitSettled();
      expect((await readFace(page, overview)).ink).toBeGreaterThan(0);
      await setFaceMode(page, 'dom');
      await expect(page.locator('canvas[data-gpu-faces]')).toHaveCount(0);
      const types = await page.evaluate(() => window.__paintDebug!.getTrace().commands.map(({ type }) => type));
      expect(types).toContain('begin');
      expect(types.some((type) => type.startsWith('surface/'))).toBe(false);
    });
  }

  test(`gpu-canvas shows an idle drawing when enabled with the ${engine} engine`, async ({ paint }) => {
    const { page } = paint;
    await seedWorkspace(page);
    await paint.goto(engine);
    await drawOverviewInk(page);
    const { revision } = await paint.waitSettled();
    await afterPresentation(page);
    await page.evaluate(() => window.__paintDebug!.clearTrace());

    await setFaceMode(page, 'gpu-canvas');
    const overview = page.locator('[data-gpu-face="studio.overview"]');
    await expect.poll(async () => (await readFace(page, overview)).ink).toBeGreaterThan(0);
    expect((await paint.waitSettled()).revision).toBe(revision);
    const views = await page.evaluate(() => window.__paintDebug!.getTrace().commands.filter(({ type }) => type === 'view'));
    expect(views).toHaveLength(engine === 'main' ? 1 : 0);
  });

  test(`gpu-overlay restores idle ink when a board plate moves away with the ${engine} engine`, async ({ paint }) => {
    const { page } = paint;
    await seedWorkspace(page, [coverPanel]);
    await paint.goto(engine);
    await drawOverviewInk(page);
    const { revision } = await paint.waitSettled();
    await afterPresentation(page);
    await setFaceMode(page, 'gpu-overlay');

    const overview = page.locator('[data-gpu-face="studio.overview"]');
    await expect.poll(async () => (await readFace(page, overview)).ink).toBeGreaterThan(0);
    const box = (await overview.boundingBox())!;
    const grip = page.getByLabel('Move floating panel');
    const start = (await grip.boundingBox())!;
    const origin = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
    await dragGrip(page, grip, { x: box.x + box.width * 0.7, y: box.y + box.height * 0.5 });
    await expect.poll(async () => (await readFace(page, overview)).ink).toBe(0);
    await expect(page.locator('canvas[data-gpu-faces="overlay"]')).toHaveCount(1);

    await page.evaluate(() => window.__paintDebug!.clearTrace());
    await dragGrip(page, grip, origin);
    await expect.poll(async () => (await readFace(page, overview)).ink).toBeGreaterThan(0);
    expect((await paint.waitSettled()).revision).toBe(revision);
    const views = await page.evaluate(() => window.__paintDebug!.getTrace().commands.filter(({ type }) => type === 'view'));
    expect(views.length).toBeLessThanOrEqual(engine === 'main' ? 1 : 0);
  });
}

test('the mounted overview follows the replacement canvas on worker → main → worker switches', async ({ paint }) => {
  const { page } = paint;
  await seedWorkspace(page);
  await paint.goto('worker');
  await setFaceMode(page, 'gpu-overlay');
  expect(await page.evaluate(() => window.__paintDebug!.dispatch('color.set', { color: '#d03060' })))
    .toMatchObject({ status: 'committed', requestId: expect.any(String) });

  const drawing = page.getByLabel(/^Drawing canvas/);
  const overview = page.locator('[data-gpu-face="studio.overview"]');
  await expect.poll(async () => (await readFace(page, overview)).paper).toBe(true);
  const mounted = (await overview.elementHandle())!;
  let ink = 0;
  for (const [step, mode] of (['main', 'worker'] as const).entries()) {
    const previousCanvas = (await drawing.elementHandle())!;
    expect(await page.evaluate(() => window.__paintDebug!.dispatch('studio.openOptions')))
      .toMatchObject({ status: 'committed', requestId: expect.any(String) });
    const options = page.getByRole('dialog', { name: 'Menu' });
    await options.getByRole('button', { name: 'Developer' }).click();
    const worker = options.getByRole('checkbox', { name: 'Drawing worker' });
    await worker.click();
    await expect.poll(async () => (await paint.waitSettled()).executionMode).toBe(mode);
    await options.getByRole('button', { name: 'Close', exact: true }).click();
    expect(await previousCanvas.evaluate((canvas) => canvas.isConnected)).toBe(false);
    expect(await mounted.evaluate((anchor) => anchor.isConnected)).toBe(true);

    const box = (await drawing.boundingBox())!;
    const y = box.y + box.height * (0.62 + step * 0.19);
    await page.mouse.move(box.x + box.width * 0.55, y);
    await page.mouse.down();
    try {
      await page.mouse.move(box.x + box.width * 0.85, y, { steps: 12 });
      await expect.poll(async () => (await readFace(page, overview)).ink).toBeGreaterThan(ink);
    } finally {
      await page.mouse.up();
    }

    await paint.waitSettled();
    ink = (await readFace(page, overview)).ink;
  }
});

test('a floating session window covers the shared GPU canvas until moved away', async ({ paint }) => {
  const { page } = paint;
  await seedWorkspace(page);
  await paint.goto('worker');
  await setFaceMode(page, 'gpu-overlay');

  const overview = page.locator('[data-gpu-face="studio.overview"]');
  const overlay = page.locator('canvas[data-gpu-faces="overlay"]');
  await expect.poll(async () => (await readFace(page, overview)).paper).toBe(true);

  expect(await page.evaluate(() => window.__paintDebug!.dispatch('window.open', { id: 'pen' })))
    .toMatchObject({ status: 'committed', requestId: expect.any(String) });
  const pen = page.getByRole('dialog', { name: 'Pen', exact: true });
  await expect(pen).toBeVisible();
  await expect.poll(async () => (await readFace(page, overview)).paper).toBe(false);
  await expect(overlay).toHaveCount(1);

  const title = (await pen.getByRole('heading', { name: 'Pen' }).boundingBox())!;
  await page.mouse.move(title.x + 5, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(title.x + 380, title.y + title.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await readFace(page, overview)).paper).toBe(true);
});

async function seedWorkspace(page: Page, extraPanels: readonly (typeof coverPanel)[] = []) {
  await page.addInitScript((settings) => {
    for (const [key, value] of Object.entries(settings)) {
      localStorage.setItem(key, JSON.stringify(value));
    }
  }, { ...faceWorkspace, [boardKey]: { version: 5, board: { panels: [...faceWorkspace[boardKey].board.panels, ...extraPanels] } } });
}

async function drawOverviewInk(page: Page) {
  expect(await page.evaluate(() => window.__paintDebug!.dispatch('color.set', { color: '#d03060' })))
    .toMatchObject({ status: 'committed', requestId: expect.any(String) });
  const { x, y, width, height } = (await page.getByLabel(/^Drawing canvas/).boundingBox())!;
  await page.mouse.move(x + width * 0.6, y + height * 0.65);
  await page.mouse.down();
  await page.mouse.move(x + width * 0.85, y + height * 0.75, { steps: 12 });
  await page.mouse.up();
}

/** Lets the browser present the last stroke before a face requests its first sample. */
async function afterPresentation(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function dragGrip(page: Page, grip: Locator, point: { x: number; y: number }) {
  const box = (await grip.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(point.x, point.y, { steps: 8 });
  await page.mouse.up();
}

async function setFaceMode(page: Page, mode: 'dom' | 'gpu-canvas' | 'gpu-overlay') {
  expect(await page.evaluate((mode) => window.__paintDebug!.dispatch('developer.setFaceMode', { mode }), mode))
    .toMatchObject({ status: 'committed', requestId: expect.any(String) });
}

const boardKey = settingsStorageName(settingsKeys.workspace.board);
const coverPanel = {
  id: 'cover-panel', at: { x: 0.37, y: 0.5 }, floating: true,
  parts: [{ id: 'undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
};
const faceWorkspace = {
  [settingsStorageName(settingsKeys.prefs.windows)]: { pen: { open: false, position: { x: 205, y: 40 } } },
  [settingsStorageName(settingsKeys.workspace.choice)]: { version: 1, active: 'custom' },
  [boardKey]: {
    version: 5,
    board: {
      panels: [{
        id: 'face-parts',
        at: { x: 0.08, y: 0.08 },
        parts: [
          { id: 'swatch', kind: 'color:swatch', cell: { column: 0, row: 0 }, span: { columns: 3, rows: 2 } },
          { id: 'overview', kind: 'view:overview', cell: { column: 4, row: 0 }, span: { columns: 6, rows: 4 } }
        ]
      }]
    }
  }
};

function checkPixel(pixel: number[], expected: number[]) {
  return pixel.every((channel, index) => Math.abs(channel - expected[index]!) <= 3) ? 'match' : pixel;
}

/** Read Chrome's composited pixels after presentation, including an overlay outside the anchor subtree. */
async function readFace(page: Page, anchor: Locator) {
  const png = (await anchor.screenshot()).toString('base64');
  return page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const { width, height } = image;
    const probe = document.createElement('canvas');
    probe.width = width;
    probe.height = height;
    const context = probe.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    const pixel = (fraction: number) => {
      const start = 4 * (Math.floor(height / 2) * width + Math.floor(fraction * width));
      return Array.from(data.slice(start, start + 3));
    };
    let ink = 0;
    for (let row = Math.floor(height / 2); row < height; row++) {
      for (let column = Math.floor(width / 2); column < width; column++) {
        const i = (row * width + column) * 4;
        if (data[i + 3] === 255 && data[i]! - data[i + 1]! > 40 && data[i + 2]! - data[i + 1]! > 10) {
          ink++;
        }
      }
    }

    return { ink, paper: pixel(0.5).every((channel) => channel > 230), left: pixel(0.1), right: pixel(0.9) };
  }, png);
}
