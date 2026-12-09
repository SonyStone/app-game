import { expect, vi } from 'vitest';

/** Expects two picker bitmaps to differ by at most one channel step where pixels are visible. */
export function expectPixels(expected: ImageData, actual: ImageData) {
  let max = 0;
  for (let i = 0; i < expected.data.length; i++) {
    // Fully transparent RGB does not affect the displayed bitmap.
    if (i % 4 !== 3 && expected.data[i - (i % 4) + 3] === 0) {
      continue;
    }

    max = Math.max(max, Math.abs(expected.data[i]! - actual.data[i]!));
  }

  expect(max).toBeLessThanOrEqual(1);
}

/** A canvas whose 2D context records every `putImageData` into `images`. */
export function recordingCanvas(size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const images: ImageData[] = [];
  vi.spyOn(canvas, 'getContext').mockReturnValue({
    createImageData: (width: number, height: number) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4)
    }),
    putImageData: (image: ImageData) => images.push({ ...image, data: image.data.slice() })
  } as unknown as ReturnType<HTMLCanvasElement['getContext']>);

  return { canvas, images };
}
