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
    expect(painted.presentedPixels.data).not.toBe(baseline.presentedPixels.data);

    await page.keyboard.press('ControlOrMeta+z');
    await paint.waitSettled();
    expect(await readSnapshot(paint, raster.id)).toEqual(baseline);

    await page.keyboard.press('ControlOrMeta+Shift+z');
    await paint.waitSettled();
    expect(await readSnapshot(paint, raster.id)).toEqual(painted);
    await paint.assertNoUnexpectedErrors();

    // Start settlement immediately after wheel navigation, before the view-save debounce fires.
    const zoomed = await page.getByLabel(/^Drawing canvas/).evaluate((canvas) => {
      canvas.dispatchEvent(new WheelEvent('wheel', { clientX: 500, clientY: 400, deltaY: -200, cancelable: true }));
      return window.__paintDebug!.waitSettled();
    });
    expect(zoomed.camera.zoom).toBeGreaterThan(initial.camera.zoom);
    expect(zoomed.recentErrors).toEqual([]);
    await paint.assertNoUnexpectedErrors();
    await page.reload();
    const reopened = await paint.waitSettled();
    expect(reopened.camera).toEqual(zoomed.camera);
    expect(
      await page.evaluate(async () => ({
        documentHash: await window.__paintDebug!.getDocumentHash(),
        layerTileHashes: await window.__paintDebug!.getLayerTileHashes()
      }))
    ).toEqual({ documentHash: painted.documentHash, layerTileHashes: painted.layerTileHashes });
  });
}

test('LEGO board exposes live and edit-mode ARIA structure', async ({ paint }) => {
  const { page } = paint;
  await paint.goto('worker');

  const board = page.getByRole('region', { name: 'Tool board' });
  await expect(board).toBeVisible();
  await expect(board).toMatchAriaSnapshot(`
    - region "Tool board":
      - group "Left docked panel":
        - button "Transform"
        - button "Lasso"
        - button "Soft round" [pressed]
        - button "Eraser"
        - button "Fill"
        - button "Local undo"
      - group "Tool panel":
        - button "Options"
        - button "Brushes"
        - button "Brush settings"
        - spinbutton "Size"
        - spinbutton "Opacity"
        - button "Undo" [disabled]
        - button "Redo" [disabled]
      - group "Tool panel":
        - button /Zoom/ [disabled]
        - button /Rotation/ [disabled]
        - button "Full screen"
      - group "Right docked panel":
        - img "Foreground color"
        - 'button "Background color: swap with the foreground"'
        - textbox "Hex color"
        - group "Color disc"
        - list "Layers"
  `);

  expect(await page.evaluate(() => window.__paintDebug!.dispatch('studio.editLayout'))).toMatchObject({
    status: 'committed'
  });
  const editBar = page.getByRole('toolbar', { name: 'Edit layout' });
  await expect(editBar).toBeVisible();

  await board.locator('[data-part="ps-size"]').click();
  await expect(board).toMatchAriaSnapshot(`
    - region "Tool board":
      - group "Left docked panel":
        - button "Transform"
        - button "Lasso"
        - button "Soft round"
        - button "Eraser"
        - button "Fill"
        - button "Local undo"
      - group "Tool panel":
        - button "Options"
        - button "Brushes"
        - button "Brush settings"
        - button "Size" [pressed]
        - button "Opacity"
        - button "Undo"
        - button "Redo"
        - button "Resize"
      - group "Tool panel":
        - button "Zoom"
        - button "Rotation"
        - button "Full screen"
      - group "Right docked panel":
        - button "Fore/back"
        - button "Hex"
        - button "Picker"
        - button "Layers strip"
      - toolbar "Selected parts":
        - button "Put away"
        - button "Duplicate"
        - button "Keep as kit"
        - button "Look"
  `);

  await editBar.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(editBar).toHaveCount(0);
  await expect(board.getByRole('spinbutton', { name: 'Size' })).toBeVisible();
  await paint.assertNoUnexpectedErrors();
});

async function readSnapshot({ page }: PaintPage, layerId: string) {
  return page.evaluate(async (id) => {
    const debug = window.__paintDebug!;
    return {
      documentHash: await debug.getDocumentHash(),
      layerTileHashes: await debug.getLayerTileHashes(),
      maskPixels: await debug.readLayerPixels(id, undefined, { target: 'mask' }),
      // A strip inside the recorded mask stroke's path, at device scale 1.
      presentedPixels: await debug.readPresentedPixels({ x: 458, y: 395, width: 80, height: 5 })
    };
  }, layerId);
}
