import { expect, test, type PaintPage } from './support/fixtures';

for (const mode of ['worker', 'main'] as const) {
  for (const { fault, code } of [
    { fault: 'renderer-error', code: 'validation' },
    { fault: 'device-lost', code: 'lost' }
  ] as const) {
    test(`${fault} preserves the drawing and allows more strokes in ${mode}`, async ({ paint }) => {
      const { page } = paint;
      expect((await paint.goto(mode)).executionMode).toBe(mode);
      await drawStroke(paint, -30);
      await paint.waitSettled();
      const before = await documentHash(paint);

      paint.expectErrors([{ code }]);
      await page.evaluate((fault) => window.__paintDebug!.injectFault(fault), fault);
      const gpuErrors = await page.evaluate(() => window.__paintDebug!.getTrace().gpuErrors);
      expect(gpuErrors).toEqual(expect.arrayContaining([expect.objectContaining({ code })]));
      if (fault === 'renderer-error') {
        await page.getByRole('button', { name: 'Restore renderer' }).click();
      }

      expect((await paint.waitSettled()).error).toBeUndefined();
      expect(await documentHash(paint)).toBe(before);
      await drawStroke(paint, 30);
      await paint.waitSettled();
      expect(await documentHash(paint)).not.toBe(before);
    });
  }

  test(`storage-error rejects one persisted settlement and the retry survives reload in ${mode}`, async ({ paint }) => {
    const { page } = paint;
    expect((await paint.goto(mode)).executionMode).toBe(mode);
    const before = await documentHash(paint);
    const message = 'Injected Paint storage write failure.';
    paint.expectErrors([{ message }]);

    await page.evaluate(() => window.__paintDebug!.injectFault('storage-error'));
    await drawStroke(paint, 0);
    await paint.waitSettled({ persisted: false });
    await expect(paint.waitSettled()).rejects.toThrow(message);
    expect((await paint.waitSettled()).saveState).toBe('saved');
    const painted = await documentHash(paint);
    expect(painted).not.toBe(before);
    await paint.assertNoUnexpectedErrors();

    await page.reload();
    await paint.waitSettled();
    expect(await documentHash(paint)).toBe(painted);
  });
}

function drawStroke({ page }: PaintPage, offsetY: number) {
  return page.evaluate((dy) => {
    const debug = window.__paintDebug!;
    const { width, height } = debug.getState().canvas;
    const y = height / 2 + dy;
    return debug.synthStroke({
      points: [
        { x: width / 2 - 40, y, time: 0, pressure: 1 },
        { x: width / 2, y, time: 50, pressure: 1 },
        { x: width / 2 + 40, y, time: 100, pressure: 1 }
      ]
    });
  }, offsetY);
}

function documentHash({ page }: PaintPage) {
  return page.evaluate(() => window.__paintDebug!.getDocumentHash());
}
