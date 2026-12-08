import { expect, test, type PaintPage } from './support/fixtures';
import { prepareRecordingReplay, readRecording } from './support/recordingReplay';

const take = await readRecording(new URL('../fixtures/recordings/pen-mask/', import.meta.url));
test.use({
  viewport: take.recording.environment.viewport,
  deviceScaleFactor: take.recording.environment.devicePixelRatio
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
