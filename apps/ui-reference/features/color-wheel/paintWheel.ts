import { hsvToHex } from './hsv';
import { maxChroma, oklchToRgb } from './oklch';
import { triangleWeights, type Point } from './triangleGeometry';
import { fromDisk } from './wheelGeometry';

/** Paint a cached 220-unit colour field; overlays and handles remain separate accessible DOM elements. */
export function paintWheel(canvas: HTMLCanvasElement, mode: 'triangle' | 'disk', hue: number, lightness: number) {
  canvas.width = 220;
  canvas.height = 220;
  const context = canvas.getContext('2d')!;
  const pixels = context.createImageData(220, 220);
  const chroma = mode === 'disk' ? Array.from({ length: 361 }, (_, h) => maxChroma(lightness, h)) : [];
  for (let y = 0; y < 220; y++) {
    for (let x = 0; x < 220; x++) {
      const point: Point = { x: x + 0.5 - 110, y: y + 0.5 - 110 };
      const radius = Math.hypot(point.x, point.y);
      let rgb: number[] | undefined;
      if (mode === 'disk' && radius <= 84) {
        const disk = fromDisk({ x: point.x / 84, y: point.y / 84 });
        rgb = oklchToRgb(lightness, disk.s * chroma[Math.round(disk.h)]!, disk.h).map((c) => Math.round(c * 255));
      } else if (mode === 'triangle') {
        const weights = triangleWeights(point, hue, 84);
        let hex: string | undefined;
        if (radius >= 88 && radius <= 110) {
          hex = hsvToHex({ h: fromDisk(point).h, s: 1, v: 1 });
        } else if (weights.every((weight) => weight >= 0)) {
          const v = weights[0] + weights[1];
          hex = hsvToHex({ h: hue, s: v > 1e-8 ? weights[0] / v : 0, v });
        }

        if (hex) {
          rgb = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
        }
      }

      if (rgb) {
        const offset = (y * 220 + x) * 4;
        pixels.data.set([...rgb, 255], offset);
      }
    }
  }

  context.putImageData(pixels, 0, 0);
}
