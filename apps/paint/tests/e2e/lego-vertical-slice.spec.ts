import { expect, test, type PaintPage } from './support/fixtures';
import { addLegoMask, hideWithMaskBrush } from './support/legoMask';
import { prepareRecordingReplay, readRecording } from './support/recordingReplay';

const take = await readRecording(new URL('../fixtures/recordings/pen-mask/', import.meta.url));
test.use({
  viewport: take.recording.environment.viewport,
  deviceScaleFactor: take.recording.environment.devicePixelRatio
});

for (const mode of ['worker', 'main'] as const) {
  test(`LEGO mask painting survives undo, redo, and reload in ${mode}`, async ({ paint }) => {
    const { page } = paint;
    const initial = await paint.goto(mode);
    expect(initial.executionMode).toBe(mode);
    const raster = initial.layers.find(({ id }) => id === initial.activeId)!;
    expect(raster.kind).toBe('raster');

    // A visible stroke beneath the mask makes changes to the presented image observable.
    await page.evaluate(() =>
      window.__paintDebug!.synthStroke({
        coordinates: 'viewport',
        points: [
          { x: 425, y: 397, time: 0, pressure: 1 },
          { x: 500, y: 397, time: 80, pressure: 1 },
          { x: 575, y: 397, time: 160, pressure: 1 }
        ]
      })
    );
    await paint.waitSettled();
    await addLegoMask(page, raster.name);
    const masked = await paint.waitSettled();
    expect(masked).toMatchObject({ activeId: raster.id, activeTarget: 'mask', activePaintable: true });
    const maskId = masked.layers.find(({ id }) => id === raster.id)?.maskId;
    expect(maskId).toBeTruthy();
    await hideWithMaskBrush(page);
    await paint.waitSettled();

    const replay = await prepareRecordingReplay(paint, { recording: take.recording });
    const baseline = await readSnapshot(paint, raster.id);
    const { commandCount, errors } = await replay();
    expect(commandCount).toBeGreaterThan(0);
    expect(errors).toEqual({ pageErrors: [], consoleErrors: [], gpuErrors: [], traceErrors: [] });
    const painted = await readSnapshot(paint, raster.id);
    expect(painted.documentHash).not.toBe(baseline.documentHash);
    expect(painted.layerTileHashes[raster.id]).toEqual(baseline.layerTileHashes[raster.id]);
    expect(painted.layerTileHashes[maskId!]).not.toEqual(baseline.layerTileHashes[maskId!]);
    expect(painted.maskPixels.channels).toBe(1);
    expect(painted.maskPixels.nonZero).toBeGreaterThan(0);
    expect(painted.maskPixels.data).not.toBe(baseline.maskPixels.data);
    expect(painted.presentedPixels.nonZero).toBeGreaterThan(0);
    expect(painted.presentedPixels.data).not.toBe(baseline.presentedPixels.data);

    await page.keyboard.press('ControlOrMeta+z');
    await paint.waitSettled();
    expect(await readSnapshot(paint, raster.id)).toEqual(baseline);

    await page.keyboard.press('ControlOrMeta+Shift+z');
    await paint.waitSettled();
    expect(await readSnapshot(paint, raster.id)).toEqual(painted);
    expect(await page.evaluate(() => window.__paintDebug!.getTrace().gpuErrors)).toEqual([]);

    await page.reload();
    await paint.waitSettled();
    expect(
      await page.evaluate(async () => ({
        documentHash: await window.__paintDebug!.getDocumentHash(),
        layerTileHashes: await window.__paintDebug!.getLayerTileHashes()
      }))
    ).toEqual({ documentHash: painted.documentHash, layerTileHashes: painted.layerTileHashes });
    expect(paint.pageErrors).toEqual([]);
    expect(paint.consoleErrors).toEqual([]);
    expect(await page.evaluate(() => window.__paintDebug!.getTrace().gpuErrors)).toEqual([]);
  });
}

async function readSnapshot({ page }: PaintPage, layerId: string) {
  return page.evaluate(async (id) => {
    const debug = window.__paintDebug!;
    return {
      documentHash: await debug.getDocumentHash(),
      layerTileHashes: await debug.getLayerTileHashes(),
      maskPixels: await debug.readLayerPixels(id, undefined, { target: 'mask' }),
      presentedPixels: await debug.readPresentedPixels({ x: 405, y: 375, width: 190, height: 45 })
    };
  }, layerId);
}
