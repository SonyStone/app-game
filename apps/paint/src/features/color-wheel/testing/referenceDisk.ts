// Frozen pre-optimization pixel oracle. Keep independent of the optimized renderers.
import { maxChroma, oklchToRgb } from '../../color';

export function referenceDisk(canvas: HTMLCanvasElement, l: number) {
  const context = canvas.getContext('2d');
  if (!context) {
    return;
  }

  const size = canvas.width;
  const image = context.createImageData(size, size);
  const most = Array.from({ length: 361 }, (_, hue) => maxChroma(l, hue));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = ((x + 0.5) / size) * 2 - 1,
        dy = ((y + 0.5) / size) * 2 - 1;
      const radius = Math.hypot(dx, dy);
      const coverage = Math.min(1, Math.max(0, (1 - radius) * (size / 2) + 0.5));
      if (coverage <= 0) {
        continue;
      }

      const hue = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
      const [r, g, b] = oklchToRgb(l, Math.min(1, radius) * most[Math.round(hue)]!, hue);
      const index = (y * size + x) * 4;
      image.data[index] = r * 255;
      image.data[index + 1] = g * 255;
      image.data[index + 2] = b * 255;
      image.data[index + 3] = coverage * 255;
    }
  }

  context.putImageData(image, 0, 0);
}
