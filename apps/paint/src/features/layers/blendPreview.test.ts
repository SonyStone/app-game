import type { BlendMode } from '@app-game/paint-core/document';
import { expect, it } from 'vitest';
import { blendModeCatalog } from './blendModeCatalog';
import { blendPreview, blendPreviewSize } from './blendPreview';

const { width, height } = blendPreviewSize;

/** Mean difference per channel, 0–255, of two previews over the columns from `left` up to `right`. */
function difference(a: Uint8ClampedArray, b: Uint8ClampedArray, left: number, right: number) {
  let sum = 0;
  for (let y = 0; y < height; y++) {
    for (let index = (y * width + left) * 4; index < (y * width + right) * 4; index++) {
      sum += Math.abs(a[index]! - b[index]!);
    }
  }

  return sum / ((right - left) * height * 3);
}

/** Mean lightness of a preview's blended half. */
function lightness(mode: BlendMode, linear = false) {
  return difference(blendPreview(mode, linear), new Uint8ClampedArray(width * height * 4), width / 2, width) - 85;
}

it('keeps the picture as it was in the left half, and shows every mode apart from every other in the right one', () => {
  const previews = blendModeCatalog.map(({ id }) => ({ id, image: blendPreview(id) }));
  const [normal] = previews;
  for (const { id, image } of previews) {
    expect(image).toHaveLength(width * height * 4);
    expect(difference(image, normal!.image, 0, width / 2 - 12), id).toBe(0);
  }

  for (const [index, a] of previews.entries()) {
    for (const b of previews.slice(index + 1)) {
      // Dissolve is Normal but for the grain of its soft edge.
      const [least, left, right] =
        a.id === 'normal' && b.id === 'dissolve' ? [20, width / 2 - 12, width / 2 + 12] : [6, width / 2, width];
      expect(difference(a.image, b.image, left, right), `${a.id} and ${b.id}`).toBeGreaterThan(least);
    }
  }
});

it('blends as the canvas does, in encoded colors and in linear light', () => {
  expect(lightness('multiply')).toBeLessThan(lightness('normal') - 40);
  expect(lightness('screen')).toBeGreaterThan(lightness('normal') + 40);
  expect(lightness('overlay', true)).not.toBeCloseTo(lightness('overlay'), 0);
});
