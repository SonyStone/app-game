import { expect, test } from './support/fixtures';

for (const mode of ['worker', 'main'] as const) {
  test(`previews and commits a flip across a sparse layer wider than a GPU texture in ${mode}`, async ({ paint }) => {
    const { page } = paint;
    const opened = await paint.goto(mode);
    expect(opened.executionMode).toBe(mode);
    const dispatch = (id: string) => page.evaluate((op) => window.__paintDebug!.dispatch(op), id);
    const hash = () => page.evaluate(() => window.__paintDebug!.getDocumentHash());
    const composed = () =>
      page.evaluate(async () => {
        const pixels = await window.__paintDebug!.readComposedPixels();
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pixels.data));
        return Array.from(new Uint8Array(hash));
      });

    // A short pair exercises sparse placement, the longer stroke also spans several GPU batches.
    for (const [x, y, length] of [
      [400, 250, mode === 'worker' ? 4300 : 80],
      [20400, 460, 80]
    ] as const) {
      await page.evaluate(
        ([x, y, length]) =>
          window.__paintDebug!.synthStroke({
            points: [
              { x, y, time: 0, pressure: 1 },
              { x: x + length, y, time: 80, pressure: 1 }
            ]
          }),
        [x, y, length] as const
      );
      await paint.waitSettled();
    }

    const original = await hash();
    const before = await composed();
    expect(await dispatch('transform.toggle')).toMatchObject({ status: 'committed' });
    await paint.waitSettled();
    await page.getByRole('button', { name: 'Flip horizontal', exact: true }).click();
    await paint.waitSettled();
    const preview = await composed();
    expect(preview).not.toEqual(before);
    expect(await hash()).toBe(original);

    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await paint.waitSettled();
    const edited = await hash();
    expect(edited).not.toBe(original);
    expect(await composed()).toEqual(preview);

    await dispatch('history.undo');
    await paint.waitSettled();
    expect(await hash()).toBe(original);
    await dispatch('history.redo');
    await paint.waitSettled();
    expect(await hash()).toBe(edited);
    await paint.assertNoUnexpectedErrors();
    await page.reload();
    await paint.waitSettled();
    expect(await hash()).toBe(edited);
    expect(await composed()).toEqual(preview);
  });
}

test('previews a Warp grid without missing or double-drawn cells and commits the bend', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();

  // At this height the page mesh has 15 cells per side. Adreno used to skip cells on this grid.
  for (let y = 192; y < 755; y += 87) {
    await page.evaluate(
      (y) =>
        window.__paintDebug!.synthStroke({
          points: [
            { x: 200, y, time: 0, pressure: 1 },
            { x: 1312, y, time: 390, pressure: 1 }
          ]
        }),
      y
    );
    await paint.waitSettled();
  }

  const hash = () => page.evaluate(() => window.__paintDebug!.getDocumentHash());
  const pixels = () => page.evaluate(async () => (await window.__paintDebug!.readComposedPixels()).data);
  const original = await hash();
  await page.evaluate(() => window.__paintDebug!.dispatch('transform.toggle'));
  await paint.waitSettled();
  const flat = Buffer.from(await pixels(), 'base64');
  await page.getByRole('button', { name: 'Warp', exact: true }).click();
  await paint.waitSettled();
  const grid = Buffer.from(await pixels(), 'base64');
  expect(grid.length).toBe(flat.length);
  expect(grid.findIndex((value, i) => Math.abs(value - flat[i]!) > 1)).toBe(-1);

  const handle = page.locator('[aria-label="Warp point"]').nth(5);
  const box = (await handle.boundingBox())!;
  await handle.hover();
  await page.mouse.down();
  await page.mouse.move(box.x + 148, box.y - 150, { steps: 8 });
  await page.mouse.up();
  await paint.waitSettled();
  expect(await hash()).toBe(original);
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await paint.waitSettled();
  expect(await hash()).not.toBe(original);
  await page.evaluate(() => window.__paintDebug!.dispatch('history.undo'));
  await paint.waitSettled();
  expect(await hash()).toBe(original);
});
