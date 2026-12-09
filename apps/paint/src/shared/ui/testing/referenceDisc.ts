// Frozen pre-optimization pixel oracle. Keep independent of the optimized renderers.
import { discColor } from '../colorDisc';

export function referenceDisc(canvas: HTMLCanvasElement, hue: number, size: number) {
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(size, size);
  const half = size / 2;
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      const { saturation, value } = discColor((column + 0.5 - half) / half, (row + 0.5 - half) / half);
      const at = (row * size + column) * 4;
      hsvChannels(hue, saturation, value, image.data, at);
      image.data[at + 3] = 255;
    }
  }

  context.putImageData(image, 0, 0);
}

/** Writes the 8-bit RGB of an HSV color into `target` at `at`. */
function hsvChannels(hue: number, saturation: number, value: number, target: Uint8ClampedArray, at: number) {
  const channel = (n: number) => {
    const k = (n + hue / 60) % 6;
    return (value - value * saturation * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  target[at] = channel(5);
  target[at + 1] = channel(3);
  target[at + 2] = channel(1);
}
