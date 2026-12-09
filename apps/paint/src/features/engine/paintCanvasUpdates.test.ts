// @vitest-environment jsdom
import { createRoot, onCleanup } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { notifyPaintCanvas, observePaintCanvas, paintCanvasVersion } from './paintCanvasUpdates';

it('keeps other canvas listeners alive after the first Solid owner disposes', () => {
  const canvas = document.createElement('canvas');
  const first = vi.fn();
  const second = vi.fn();
  const dispose = createRoot((dispose) => {
    onCleanup(observePaintCanvas(canvas, first));
    return dispose;
  });
  const stop = observePaintCanvas(canvas, second);
  notifyPaintCanvas(canvas);
  dispose();
  notifyPaintCanvas(canvas);
  notifyPaintCanvas(document.createElement('canvas'));
  stop();
  notifyPaintCanvas(canvas);

  expect(first.mock.calls).toEqual([[1]]);
  expect(second.mock.calls).toEqual([[1], [2]]);
  expect(paintCanvasVersion(canvas)).toBe(3);
});
