import { expect, test, type PaintPage } from './support/fixtures';
import { prepareRecordingReplay, readRecording } from './support/recordingReplay';
import { pixelIntentTape, pixelTapeRect, pixelTapeRgba } from '@app-game/paint-core/testing/pixelIntentTape';
import { readFileSync } from 'node:fs';
import { maskUndoAppDocumentHash, maskUndoDocumentHash, maskUndoPixelTileHash, maskUndoRefreeze } from '@app-game/paint-core/testing/maskUndoBaseline';

const take = await readRecording(new URL('../fixtures/recordings/pen-mask/', import.meta.url));
test.use({
  viewport: take.recording.environment.viewport,
  deviceScaleFactor: take.recording.environment.devicePixelRatio
});

test('both browser modes present the shared Node replay fixture byte for byte', async ({ paint }) => {
  for (const version of [1, 2] as const) {
    const tape = await pixelIntentTape(version);
    for (const mode of ['worker', 'main'] as const) {
      const target = await paint.newIsolatedPage();
      expect((await target.goto(mode)).executionMode).toBe(mode);
      const replay = await target.page.evaluate(({ json, rect }) =>
        window.__paintDebug!.replayIntents(JSON.parse(json), { presented: rect }),
      { json: JSON.stringify(tape), rect: pixelTapeRect });
      expect(replay.presented).toMatchObject(pixelTapeRect);
      expect([...Buffer.from(replay.presented!.data, 'base64')]).toEqual(pixelTapeRgba);
    }
  }
});

for (const mode of ['worker', 'main'] as const) {
  test(`the pen-mask recording is deterministic in ${mode}`, async ({ paint }, testInfo) => {
    const first = await runReplay(paint);
    const second = await runReplay(await paint.newIsolatedPage());
    expect(second.documentHash).toBe(first.documentHash);
    expect(second.layerTileHashes).toEqual(first.layerTileHashes);
    await testInfo.attach('replay hashes', {
      body: JSON.stringify([first, second], null, 2),
      contentType: 'application/json'
    });

    async function runReplay(replayPage: PaintPage) {
      expect((await replayPage.goto(mode)).executionMode).toBe(mode);
      const replay = await prepareRecordingReplay(replayPage, take);
      const baseline = await replayPage.page.evaluate(async () => {
        const debug = window.__paintDebug!;
        return { state: debug.getState(), layerTileHashes: await debug.getLayerTileHashes() };
      });
      const { activeId, activeTarget, layers } = baseline.state;
      const maskId = layers.find(({ id }) => id === activeId)?.maskId;
      expect(activeTarget).toBe('mask');
      expect(maskId).toBeTruthy();

      const result = await replay();
      const maskPixels = await replayPage.page.evaluate(
        (id) => window.__paintDebug!.readLayerPixels(id, undefined, { target: 'mask' }),
        activeId
      );
      expect(result.commandCount).toBeGreaterThan(0);
      expect(result.errors).toEqual({ pageErrors: [], consoleErrors: [], gpuErrors: [], traceErrors: [] });
      expect(result.layerTileHashes[maskId!]).toBeDefined();
      expect(result.layerTileHashes[maskId!]).not.toEqual(baseline.layerTileHashes[maskId!]);
      expect(result.layerTileHashes[activeId]).toEqual(baseline.layerTileHashes[activeId]);
      expect(maskPixels.nonZero).toBeGreaterThan(0);
      return result;
    }
  });
}

const maskUndoTape = JSON.parse(readFileSync(new URL('../../../../packages/paint-core/tests/fixtures/maskUndoIntentTape.json', import.meta.url), 'utf8'));

for (const mode of ['worker', 'main'] as const) {
  test(`maskUndoIntentTape keeps the frozen hashes in ${mode}`, async ({ paint }) => {
    const tape = maskUndoTape;
    const target = await paint.newIsolatedPage();
    expect((await target.goto(mode)).executionMode).toBe(mode);
    const replay = await target.page.evaluate((json) =>
      window.__paintDebug!.replayIntents(JSON.parse(json)),
    JSON.stringify(tape));
    const hint = `The app adds frames to Node baseline ${maskUndoDocumentHash}. If intentional, re-freeze with ${maskUndoRefreeze} and review maskUndoBaseline.ts.`;
    expect(Object.values(replay.tiles), hint).toEqual([{ '0,0': maskUndoPixelTileHash }, {}]);
    expect(replay.documentHash, hint).toBe(maskUndoAppDocumentHash);
  });
}

test('a worker intent tape replays committed pixels in worker and main-thread modes', async ({ paint }, testInfo) => {
  await paint.goto('worker');
  const { tape, documentHash, tiles, presented, rect } = await paint.page.evaluate(async () => {
    const debug = window.__paintDebug!;
    await debug.startIntents();
    const { width, height } = debug.getState().canvas;
    const center = { x: width / 2, y: height / 2 };
    const stroke = () => debug.synthStroke({ points: [
      { x: center.x - 30, y: center.y, pressure: 0.7, time: 11 },
      { x: center.x, y: center.y + 12, pressure: 0.8, time: 25 },
      { x: center.x + 30, y: center.y, pressure: 0.9, time: 39 }
    ] });
    await stroke();
    await debug.waitSettled();
    const { activeId: id } = debug.getState();
    const mask = await debug.dispatch('layer.addMask', { id });
    if (mask.status !== 'committed') {
      throw new Error(`Could not add the tape's mask: ${mask.status}`);
    }
    await debug.dispatch('layer.setMaskPaint', { paint: 'hide' });
    await stroke();
    const tape = await debug.exportIntents();
    const rect = {
      x: Math.round(center.x * devicePixelRatio) - 40,
      y: Math.round(center.y * devicePixelRatio) - 24,
      width: 80, height: 48
    };
    return {
      tape, rect,
      documentHash: await debug.getDocumentHash(),
      tiles: await debug.getLayerTileHashes(),
      presented: await debug.readPresentedPixels(rect)
    };
  });
  expect(tape.header.schema).toBe('paint-intents');
  expect(Object.values(tiles).filter((plane) => Object.keys(plane).length > 0)).toHaveLength(2);
  await testInfo.attach('paint intent tape', { body: JSON.stringify(tape), contentType: 'application/json' });

  const hashes: string[] = [];
  for (const mode of ['worker', 'main'] as const) {
    const target = await paint.newIsolatedPage();
    expect((await target.goto(mode)).executionMode).toBe(mode);
    const replay = await target.page.evaluate(({ json, rect }) =>
      window.__paintDebug!.replayIntents(JSON.parse(json), { presented: rect }), { json: JSON.stringify(tape), rect });
    expect(replay.documentHash).toBe(documentHash);
    expect(replay.tiles).toEqual(tiles);
    expect(replay.presented).toMatchObject(rect);
    const expected = Buffer.from(presented.data, 'base64');
    const actual = Buffer.from(replay.presented!.data, 'base64');
    expect(actual.length).toBe(expected.length);
    const meanChannelDifference = expected.reduce((sum, byte, index) => sum + Math.abs(byte - actual[index]!), 0) / expected.length;
    expect(meanChannelDifference).toBeLessThanOrEqual(1);
    hashes.push(replay.documentHash);
  }
  console.info(`[intent tape] source=${documentHash} worker=${hashes[0]} main=${hashes[1]}`);
});
