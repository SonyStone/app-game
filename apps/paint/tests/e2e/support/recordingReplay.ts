import { readFile } from 'node:fs/promises';
import type { InputRecording } from '../../../src/features/recording/inputRecording';
import type { PaintPage } from './fixtures';

/** Reads a take and its portable starting document from a recording directory. */
export async function readRecording(directory: URL) {
  const recording: InputRecording = JSON.parse(await readFile(new URL('recording.json', directory), 'utf8'));
  const startPaintBase64 = await readFile(new URL(recording.files.document ?? 'start.paint', directory), 'base64');
  return { recording, startPaintBase64 };
}

/** Restores the take at its initial viewport and returns a replay function, allowing callers to inspect the baseline. */
export async function prepareRecordingReplay(
  paint: PaintPage,
  { recording, startPaintBase64 }: { recording: InputRecording; startPaintBase64?: string }
) {
  const { page } = paint;
  await page.setViewportSize(recording.environment.viewport);
  await paint.waitSettled();
  if (startPaintBase64 !== undefined) {
    await page.evaluate((base64) => window.__paintDebug!.loadPaintFile(base64), startPaintBase64);
    await paint.assertNoUnexpectedErrors();
  }

  return async function replayRecording() {
    const result = await page.evaluate(async (recording) => {
      const debug = window.__paintDebug!;
      const commandCount = await debug.replayRecording(recording);
      const documentHash = await debug.getDocumentHash();
      const layerTileHashes = await debug.getLayerTileHashes();
      const { gpuErrors, errors } = debug.getTrace();
      return { documentHash, layerTileHashes, commandCount, gpuErrors, errors };
    }, recording);
    await paint.assertNoUnexpectedErrors();

    return {
      documentHash: result.documentHash,
      layerTileHashes: result.layerTileHashes,
      commandCount: result.commandCount,
      errors: {
        pageErrors: [...paint.pageErrors],
        consoleErrors: [...paint.consoleErrors],
        gpuErrors: result.gpuErrors,
        traceErrors: result.errors
      }
    };
  };
}
