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
  expect(chooseEraser).toMatchObject({ status: 'committed' });
  const afterEraser = await paint.waitSettled();
  expect(afterEraser.tool).toBe('eraser');

  const chooseBrush = await page.evaluate(() => window.__paintDebug!.dispatch('tool.choose', { tool: 'brush' }));
  expect(chooseBrush).toMatchObject({ status: 'committed' });
  const afterBrush = await paint.waitSettled();
  expect(afterBrush.tool).toBe('brush');

  // Invalid params and unknown ids return typed outcomes without producing editor errors.
  const invalid = await page.evaluate(() => window.__paintDebug!.dispatch('tool.choose', { tool: 'not-a-tool' }));
  expect(invalid).toMatchObject({ status: 'refused', code: 'invalid-params' });

  const unknown = await page.evaluate(() => window.__paintDebug!.dispatch('no.such.operator'));
  expect(unknown).toMatchObject({ status: 'refused', code: 'unknown-operator' });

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
  expect(undoResult).toMatchObject({ status: 'committed', requestId: expect.any(String) });
  await paint.waitSettled();
  const undoneHash = await page.evaluate(() => window.__paintDebug!.getDocumentHash());
  expect(undoneHash).toBe(baselineHash);

  const traceOperators = await page.evaluate(() => window.__paintDebug!.getTrace().operators);
  expect(traceOperators.map((entry) => [entry.id, entry.source, entry.status])).toEqual(
    expect.arrayContaining([
      ['tool.choose', 'debug', 'committed'],
      ['tool.choose', 'debug', 'refused'],
      ['no.such.operator', 'debug', 'refused'],
      ['history.undo', 'debug', 'committed']
    ])
  );

  await paint.assertNoUnexpectedErrors();
});

test('developer toggles commit when switching off', async ({ paint }) => {
  await paint.goto();

  for (const id of [
    'developer.toggleDebug',
    'developer.toggleLiveTail',
    'developer.toggleAdaptiveQuality',
    'developer.togglePenCursor',
    'developer.togglePerformanceMonitor'
  ]) {
    const results = await paint.page.evaluate(async (id) => {
      const debug = window.__paintDebug!;
      return [await debug.dispatch(id), await debug.dispatch(id)];
    }, id);
    expect(results.map(({ status }) => status), id).toEqual(['committed', 'committed']);
  }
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

test('a corrupt drawing rolls back and shows the import error', async ({ paint }) => {
  const { page } = paint;
  await paint.goto();
  const baseline = await page.evaluate(() => window.__paintDebug!.getDocumentHash());
  const outcome = await page.evaluate(() =>
    window.__paintDebug!.dispatch('file.import', { file: new Blob(['corrupt drawing']) })
  );
  expect(outcome).toMatchObject({ status: 'rolled-back', reason: expect.any(String), requestId: expect.any(String) });
  if (outcome.status !== 'rolled-back') {
    throw new Error('Expected a rolled-back import.');
  }

  await expect(page.getByRole('alert')).toContainText(outcome.reason);
  await paint.waitSettled();
  expect(await page.evaluate(() => window.__paintDebug!.getDocumentHash())).toBe(baseline);
});

test('settles queued opacity writes against the captured layer and reports a rejected mutation', async ({ paint }) => {
  const { page } = paint;
  const initial = await paint.goto();
  const first = initial.activeId;
  const second = await page.evaluate(async () => {
    const debug = window.__paintDebug!;
    await debug.dispatch('layer.action', { type: 'add' });
    return debug.getState().activeId;
  });
  expect(second).not.toBe(first);

  // Another edit, such as choosing a layer, applies the open transform first.
  const applied = await page.evaluate(async (id) => {
    const debug = window.__paintDebug!;
    const { width, height } = debug.getState().canvas;
    await debug.synthStroke({ points: [
      { x: width / 2 - 25, y: height / 2, time: 0, pressure: 1 },
      { x: width / 2 + 25, y: height / 2, time: 60, pressure: 1 }
    ] });
    await debug.waitSettled({ persisted: false });
    await debug.dispatch('transform.toggle');
    const outcome = await debug.dispatch('layer.action', { type: 'select', id });
    const missingWrite = await debug.setProperty('layer[missing-layer].opacity', 0.2);
    const activeId = debug.getState().activeId;
    const transforming = debug.listOperators().find((operator) => operator.id === 'transform.confirm')?.enabled;
    return { outcome, missingWrite, activeId, transforming };
  }, first);
  expect(applied).toMatchObject({
    outcome: { status: 'committed' },
    missingWrite: { status: 'refused', code: 'missing-target', requestId: expect.any(String) },
    activeId: first, transforming: false
  });
  await page.evaluate((id) => window.__paintDebug!.dispatch('layer.action', { type: 'select', id }), second);

  const updates = await page.evaluate(async (first) => {
    const debug = window.__paintDebug!;
    const key = `layer[${first}].opacity`;
    const changed = await debug.setProperty(key, 0.4);
    const unchanged = await debug.setProperty(key, 0.4);
    const beforeDelete = debug.getState();
    const deleted = debug.dispatch('layer.action', { type: 'delete', id: first });
    const stale = debug.setProperty(key, 0.2);
    const [deletion, missing] = await Promise.all([deleted, stale]);
    const invalid = await debug.setProperty(key, -1);
    const deletedWrite = await debug.setProperty(key, 0.2);
    const trace = 'requestId' in deletedWrite
      ? debug.getTrace().operators.find((entry) => entry.requestId === deletedWrite.requestId)
      : undefined;
    return { changed, unchanged, beforeDelete, deletion, missing, invalid, deletedWrite, trace, afterDelete: debug.getState() };
  }, first);
  expect(updates.changed).toMatchObject({ status: 'committed', requestId: expect.any(String) });
  expect(updates.unchanged).toMatchObject({ status: 'noop', requestId: expect.any(String) });
  expect(updates.beforeDelete).toMatchObject({
    activeId: second, layers: [{ id: first, opacity: 0.4 }, { id: second, opacity: 1 }]
  });
  expect(updates.deletion).toMatchObject({ status: 'committed' });
  expect(updates.missing).toMatchObject({ status: 'refused', reason: `Layer ${first} does not exist.` });
  expect(updates.invalid).toMatchObject({ status: 'refused', code: 'invalid-params', requestId: expect.any(String) });
  expect(updates.deletedWrite).toMatchObject({ status: 'refused', code: 'missing-target', requestId: expect.any(String) });
  expect(updates.trace).toMatchObject({ id: 'layer.action', source: 'debug', status: 'refused' });
  expect(updates.afterDelete.layers).toMatchObject([{ id: second, opacity: 1 }]);

  const rejected = await page.evaluate(async (id) => {
    const debug = window.__paintDebug!;
    const before = debug.getState().revision;
    const outcome = await debug.dispatch('layer.action', { type: 'update', id, patch: { opacity: 0.2, blend: 'pass-through' } });
    return { before, outcome, after: debug.getState().revision };
  }, second);
  expect(rejected.outcome).toMatchObject({
    status: 'rolled-back', requestId: expect.any(String), reason: 'Only a folder can be Pass Through.'
  });
  expect(rejected.after).toBe(rejected.before);
});
