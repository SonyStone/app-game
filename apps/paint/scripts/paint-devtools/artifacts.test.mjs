import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { captureScreenshot, comparePngs, diffImages } from './artifacts.mjs';

test('compares synthetic PNGs with a threshold and writes matching input and diff artifacts', async (t) => {
  const outputDir = await mkdtemp(join(tmpdir(), 'paint-diff-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const reference = Buffer.from([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
  const changed = Buffer.from([0, 0, 0, 255, 10, 15, 0, 255, 0, 0, 60, 255, 0, 0, 0, 255]);
  const sample = (rgba) => async (method) => {
    assert.equal(method, 'readPresentedPixels');
    return { width: 2, height: 2, channels: 4, data: rgba.toString('base64') };
  };
  const expected = await captureScreenshot({ outputDir }, sample(reference));
  const actual = await captureScreenshot({ outputDir }, sample(changed));
  assert.notEqual(actual.hash, expected.hash);

  const { expectedPath, actualPath, diffPath, ...metrics } = await comparePngs({
    expectedPath: expected.path, actualPath: actual.path, threshold: 15, outputDir
  }, () => assert.fail('A disk comparison must work with no page'));
  assert.deepEqual(metrics, { mismatchedPixels: 1, mismatchRatio: 0.25, maxChannelDelta: 60, meanDelta: 85 / 16,
    bbox: { x: 0, y: 1, width: 1, height: 1 } });
  assert.deepEqual(await readFile(expectedPath), await readFile(expected.path));
  assert.deepEqual(await readFile(actualPath), await readFile(actual.path));
  const { PNG } = createRequire(import.meta.resolve('@app-game/abr-parser'))('pngjs');
  assert.deepEqual(PNG.sync.read(await readFile(diffPath)).data,
    Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0]));
});

test('reports empty diffs and transparent size changes', () => {
  const pixel = { width: 1, height: 1, data: Buffer.alloc(4) };
  const { image: _image, ...same } = diffImages(pixel, pixel);
  assert.deepEqual(same, { mismatchedPixels: 0, mismatchRatio: 0, maxChannelDelta: 0, meanDelta: 0, bbox: null });

  const { image: _wide, ...changed } = diffImages(pixel, { width: 2, height: 1, data: Buffer.alloc(8) }, 255);
  assert.deepEqual(changed, { mismatchedPixels: 1, mismatchRatio: 0.5, maxChannelDelta: 0, meanDelta: 0,
    bbox: { x: 1, y: 0, width: 1, height: 1 } });
});
