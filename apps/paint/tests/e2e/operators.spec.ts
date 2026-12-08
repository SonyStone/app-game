import { expect, test } from './support/fixtures';

test('operator debug bridge lists operators, validates params, switches tools, and undoes strokes', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();

  const initialOperators = await page.evaluate(() => window.__paintDebug!.listOperators());
  const byId = new Map(initialOperators.map((operator) => [operator.id, operator]));

  for (const id of [
    'history.undo',
    'history.redo',
    'tool.choose',
    'tool.toggle',
    'camera.zoomBy',
    'camera.resetZoom',
    'selection.copy',
    'file.download',
    'symmetry.toggle',
    'studio.openBrushEditor',
    'studio.openOptions',
    'workspace.switch'
  ]) {
    expect(byId.has(id), `Expected operator "${id}" in listOperators()`).toBe(true);
    expect(typeof byId.get(id)!.enabled).toBe('boolean');
  }

  expect(byId.get('history.undo')!.enabled).toBe(true);
  expect(byId.get('tool.choose')!.enabled).toBe(true);
  expect(byId.get('workspace.switch')!.enabled).toBe(true);

  // Valid dispatch updates editor tool state.
  const chooseEraser = await page.evaluate(() => window.__paintDebug!.dispatch('tool.choose', { tool: 'eraser' }));
  expect(chooseEraser).toEqual({ status: 'ok' });
  const afterEraser = await paint.waitSettled();
  expect(afterEraser.tool).toBe('eraser');

  const chooseBrush = await page.evaluate(() => window.__paintDebug!.dispatch('tool.choose', { tool: 'brush' }));
  expect(chooseBrush).toEqual({ status: 'ok' });
  const afterBrush = await paint.waitSettled();
  expect(afterBrush.tool).toBe('brush');

  // Invalid params and unknown ids return typed outcomes without producing editor errors.
  const invalid = await page.evaluate(() => window.__paintDebug!.dispatch('tool.choose', { tool: 'not-a-tool' }));
  expect(invalid).toMatchObject({ status: 'invalid-params', id: 'tool.choose' });

  const unknown = await page.evaluate(() => window.__paintDebug!.dispatch('no.such.operator'));
  expect(unknown).toEqual({ status: 'unknown-operator', id: 'no.such.operator' });

  // Draw a stroke, then undo it through the operator dispatcher and confirm the document hash restores.
  const baselineHash = await page.evaluate(() => window.__paintDebug!.getDocumentHash());
  await page.evaluate(() =>
    window.__paintDebug!.synthStroke({
      coordinates: 'viewport',
      points: [
        { x: 380, y: 320, time: 0, pressure: 0.9 },
        { x: 460, y: 340, time: 60, pressure: 0.9 },
        { x: 540, y: 360, time: 120, pressure: 0.9 }
      ]
    })
  );
  await paint.waitSettled();
  const paintedHash = await page.evaluate(() => window.__paintDebug!.getDocumentHash());
  expect(paintedHash).not.toBe(baselineHash);

  const canUndoAfterDraw = await page.evaluate(
    () => window.__paintDebug!.listOperators().find((op) => op.id === 'history.undo')?.enabled
  );
  expect(canUndoAfterDraw).toBe(true);

  const undoResult = await page.evaluate(() => window.__paintDebug!.dispatch('history.undo'));
  expect(undoResult).toEqual({ status: 'ok' });
  await paint.waitSettled();
  const undoneHash = await page.evaluate(() => window.__paintDebug!.getDocumentHash());
  expect(undoneHash).toBe(baselineHash);

  const traceOperators = await page.evaluate(() => window.__paintDebug!.getTrace().operators);
  expect(traceOperators.map((entry) => [entry.id, entry.source, entry.status])).toEqual(
    expect.arrayContaining([
      ['tool.choose', 'debug', 'ok'],
      ['tool.choose', 'debug', 'invalid-params'],
      ['no.such.operator', 'debug', 'unknown-operator'],
      ['history.undo', 'debug', 'ok']
    ])
  );

  await paint.assertNoUnexpectedErrors();
});

test('Ctrl+Z cancels the first stroke while undo history is empty', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const baseline = await page.evaluate(() => window.__paintDebug!.getDocumentHash());
  await page.mouse.move(380, 320);
  await page.mouse.down();
  await page.mouse.move(520, 340, { steps: 4 });
  expect(await page.evaluate(() => window.__paintDebug!.getState())).toMatchObject({
    canUndo: false, queue: { drawing: true }
  });

  await page.keyboard.press('Control+z');
  await page.mouse.up();
  await paint.waitSettled();
  expect(await page.evaluate(() => window.__paintDebug!.getDocumentHash())).toBe(baseline);
});

test('debug import reports a corrupt drawing as failed', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const baseline = await page.evaluate(() => window.__paintDebug!.getDocumentHash());
  const outcome = await page.evaluate(() =>
    window.__paintDebug!.dispatch('file.import', { file: new Blob(['corrupt drawing']) })
  );
  expect(outcome).toMatchObject({ id: 'file.import', status: 'failed', message: expect.any(String) });
  if (outcome.status === 'failed') {
    paint.expectErrors([{ message: outcome.message }]);
  }

  await paint.waitSettled();
  expect(await page.evaluate(() => window.__paintDebug!.getDocumentHash())).toBe(baseline);
});
