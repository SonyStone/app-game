import type { PaintEngine } from '../engine';

/**
 * Copies the visible canvas to the system clipboard as a PNG; `undefined` where the browser cannot take a picture. The
 * command rejects when the engine cannot export or the browser refuses the clipboard.
 */
export function createPictureCopy(engine: Pick<PaintEngine, 'exportFile'>) {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
    return undefined;
  }

  return async () => {
    const picture = engine.exportFile('view').then((result) => {
      if (result.isErr()) {
        throw result.error;
      }

      return result.value;
    });
    // Safari takes the clipboard only within the press, so the item gets the picture while it is still being made.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture })]);
  };
}
