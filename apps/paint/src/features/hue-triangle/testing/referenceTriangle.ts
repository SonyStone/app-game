// Frozen pre-optimization pixel oracle. Keep independent of the optimized renderers.
import { triangleCorners } from '../triangleGeometry';

const size = 220;
const triangleRadius = 84;

export function referenceTriangle(canvas: HTMLCanvasElement, angle: number, hue: number) {
  const context = canvas.getContext('2d');
  if (!context) {
    return;
  }

  const pixels = canvas.width;
  const image = context.createImageData(pixels, pixels);
  const scale = size / pixels;
  const [hr, hg, hb] = [5, 3, 1].map((n) => {
    const k = (n + hue / 60) % 6;
    return 255 * (1 - Math.max(0, Math.min(k, 4 - k, 1)));
  }) as [number, number, number];
  const { hue: p, white: q, black: r } = triangleCorners(angle, triangleRadius);
  const area = (q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y);
  const height = 1.5 * triangleRadius;
  for (let y = 0; y < pixels; y++) {
    const py = (y + 0.5) * scale - size / 2;
    for (let x = 0; x < pixels; x++) {
      const px = (x + 0.5) * scale - size / 2;
      const wa = ((q.x - px) * (r.y - py) - (r.x - px) * (q.y - py)) / area;
      const wb = ((r.x - px) * (p.y - py) - (p.x - px) * (r.y - py)) / area;
      const inside = Math.min(wa, wb, 1 - wa - wb) * height;
      const alpha = Math.min(1, Math.max(0, inside / scale + 0.5));
      if (!alpha) {
        continue;
      }

      const a = Math.max(0, wa),
        b = Math.max(0, wb);
      const index = (y * pixels + x) * 4;
      image.data[index] = a * hr + b * 255;
      image.data[index + 1] = a * hg + b * 255;
      image.data[index + 2] = a * hb + b * 255;
      image.data[index + 3] = alpha * 255;
    }
  }

  context.putImageData(image, 0, 0);
}
