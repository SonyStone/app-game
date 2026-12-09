import type { Locator, Page } from '@playwright/test';
import { settingsKeys, settingsStorageName } from '../../src/shared/settings/settingsStore';
import { expect, test } from './support/fixtures';

test.use({ viewport: { width: 960, height: 720 }, deviceScaleFactor: 1 });

for (const engine of ['worker', 'main'] as const) {
  for (const mode of ['gpu-canvas', 'gpu-overlay'] as const) {
    test(`${mode} presents swatch and live overview with the ${engine} engine`, async ({ paint }) => {
      const { page } = paint;
      await page.addInitScript((settings) => {
        for (const [key, value] of Object.entries(settings)) {
          localStorage.setItem(key, JSON.stringify(value));
        }
      }, faceWorkspace);

      expect((await paint.goto(engine)).executionMode).toBe(engine);
      await page.evaluate(() => window.__paintDebug!.clearTrace());
      const setMode = (mode: string) => page.evaluate((mode) =>
        window.__paintDebug!.dispatch('developer.setFaceMode', { mode }), mode);
      expect(await page.evaluate(() => window.__paintDebug!.dispatch('color.set', { color: '#d03060' })))
        .toMatchObject({ status: 'ok' });
      expect(await setMode(mode)).toMatchObject({ status: 'ok' });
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
      expect(await setMode('dom')).toMatchObject({ status: 'ok' });
      await expect(page.locator('canvas[data-gpu-faces]')).toHaveCount(0);
      const types = await page.evaluate(() => window.__paintDebug!.getTrace().commands.map(({ type }) => type));
      expect(types).toContain('begin');
      expect(types.some((type) => type.startsWith('surface/'))).toBe(false);
    });
  }
}

const faceWorkspace = {
  [settingsStorageName(settingsKeys.workspace.choice)]: { version: 1, active: 'custom' },
  [settingsStorageName(settingsKeys.workspace.board)]: {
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
