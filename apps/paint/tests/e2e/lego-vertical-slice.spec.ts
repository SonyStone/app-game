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
  await expect(board.getByRole('group', { name: 'Tool panel' })).toHaveCount(4);

  const toolPanel = board
    .getByRole('group', { name: 'Tool panel' })
    .filter({ has: page.getByRole('spinbutton', { name: 'Size' }) });
  await expect(toolPanel).toMatchAriaSnapshot(`
    - group "Tool panel":
      - button "Options"
      - button "Brushes"
      - button "Brush settings"
      - spinbutton "Size"
      - spinbutton "Opacity"
      - button "Undo" [disabled]
      - button "Redo" [disabled]
  `);

  // Enter edit mode through the real UI path: Options -> Parts and Options -> Edit layout.
  await toolPanel.getByRole('button', { name: 'Options' }).click();
  const optionsDialog = page.getByRole('dialog', { name: 'Parts and Options' });
  await expect(optionsDialog).toBeVisible();
  await optionsDialog.getByRole('button', { name: 'Edit layout' }).click();

  const editBar = page.getByRole('toolbar', { name: 'Edit layout' });
  await expect(editBar).toBeVisible();
  await expect(editBar).toMatchAriaSnapshot(`
    - toolbar "Edit layout":
      - button "Parts"
      - button "Pen menu"
      - button "Duplicate" [disabled]
      - button "Keep as kit" [disabled]
      - button "Put away" [disabled]
      - button "Done"
  `);

  const editSurface = board.getByRole('group', { name: 'Edit board tiles' });
  await editSurface.focus();
  await page.keyboard.press('Enter');
  await expect(board.locator('[data-part][aria-pressed="true"]')).toHaveCount(1);

  const editToolPanel = board
    .getByRole('group', { name: 'Tool panel' })
    .filter({ has: page.getByRole('button', { name: 'Size' }) });
  const sizeBox = (await editToolPanel.getByRole('button', { name: 'Size' }).boundingBox())!;
  await page.mouse.click(sizeBox.x + sizeBox.width / 2, sizeBox.y + sizeBox.height / 2);

  await expect(editToolPanel).toMatchAriaSnapshot(`
    - group "Tool panel":
      - button "Options"
      - button "Brushes"
      - button "Brush settings"
      - button "Size" [pressed]
      - button "Opacity"
      - button "Undo"
      - button "Redo"
  `);
  await expect(editBar).toMatchAriaSnapshot(`
    - toolbar "Edit layout":
      - button "Parts"
      - button "Pen menu"
      - button "Duplicate"
      - button "Keep as kit"
      - button "Look"
      - button "Put away"
      - button "Done"
  `);
  await expect(board.getByRole('button', { name: 'Resize' })).toHaveCount(0);
  await expect(board.locator('[data-panel="ps-tools"]').getByRole('button')).toHaveCount(6);
  await expect(board.locator('[data-panel="ps-panels"]').getByRole('button')).toHaveCount(7);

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
