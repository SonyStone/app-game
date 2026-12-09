import { expect, test } from './support/fixtures';

// No breadcrumb sink: this spec runs the production frame path, without frame breadcrumbs.
test.use({ breadcrumbSink: false });

for (const mode of ['worker', 'main'] as const) {
  test(`reports committed edits and interrupted previews in ${mode}`, async ({ paint }) => {
    const { page } = paint;
    const opened = await paint.goto(mode);
    expect(opened.executionMode).toBe(mode);

    await page.evaluate(async () => {
      const debug = window.__paintDebug!;
      debug.clearTrace();
      const { width, height } = debug.getState().canvas;
      await debug.synthStroke({ points: [
        { x: width / 2 - 40, y: height / 2, time: 0, pressure: 1 },
        { x: width / 2, y: height / 2, time: 50, pressure: 1 },
        { x: width / 2 + 40, y: height / 2, time: 100, pressure: 1 }
      ] });
    });
    const drawn = await paint.waitSettled();
    const stroke = await page.evaluate(async () => {
      const debug = window.__paintDebug!;
      return { receipt: debug.getLastReceipt(), hash: await debug.getDocumentHash(), events: debug.getTrace().events };
    });
    expect(stroke.receipt).toMatchObject({
      kind: 'stroke', status: 'committed', revision: drawn.revision,
      dirtyLayers: [drawn.activeId], documentHash: stroke.hash
    });
    const strokeMilestones = stroke.events.filter(({ type, details }) => type === 'milestone' && details.opId === stroke.receipt?.opId);
    const strokeStages = strokeMilestones.map(({ details }) => details.milestone);
    expect(strokeStages[0]).toBe('accepted');
    expect(strokeStages[1]).toBe('committed');
    expect(strokeStages).toEqual(expect.arrayContaining(['hashed', 'presented', 'durable']));
    expect(new Set(strokeMilestones.map(({ details }) => details.generation)).size).toBe(1);

    const dispatch = (id: string) => page.evaluate((operator) => window.__paintDebug!.dispatch(operator), id);
    expect(await dispatch('history.undo')).toMatchObject({ status: 'ok' });
    const undone = await paint.waitSettled();
    expect(await page.evaluate(() => window.__paintDebug!.getLastReceipt())).toMatchObject({
      kind: 'history', status: 'committed', revision: undone.revision, dirtyLayers: [drawn.activeId]
    });

    expect(await dispatch('history.redo')).toMatchObject({ status: 'ok' });
    const redone = await paint.waitSettled();
    expect(await dispatch('transform.toggle')).toMatchObject({ status: 'ok' });
    await paint.waitSettled();
    // The editor routes Undo to the open Transform instead of stepping back in history.
    expect(await dispatch('history.undo')).toMatchObject({ status: 'ok' });
    await paint.waitSettled();
    const { last, receipts, events } = await page.evaluate(() => {
      const debug = window.__paintDebug!;
      return { last: debug.getLastReceipt(), ...debug.getTrace() };
    });
    expect(last).toMatchObject({
      kind: 'edit', status: 'rolled-back', revision: redone.revision, dirtyLayers: [], documentHash: stroke.hash
    });
    expect(receipts).toHaveLength(4);
    expect(receipts.at(-1)).toEqual(last);
    expect(receipts.map(({ opId }) => opId)).toEqual(receipts.map(({ opId }) => opId).toSorted((a, b) => a - b));
    expect(events.filter(({ type, details }) => type === 'milestone' && details.opId === last?.opId)
      .map(({ details }) => details.milestone)).toEqual(['accepted', 'rolled-back', 'hashed']);
    await paint.assertNoUnexpectedErrors();
  });
}
