import type { BlendMode } from '@app-game/paint-core/document';
import { expect, it } from 'vitest';
import { blendModeCatalog } from './blendModeCatalog';
import { blendPreview, blendPreviewSize } from './blendPreview';

const { width, height } = blendPreviewSize;

/** Where the stroke lies, in rows and, for its faint end, in columns. */
const strokeRows = [40, 132] as const;
const strokeEnd = [184, 232] as const;

/** Mean difference per channel, 0–255, of two previews over the `rows` and `columns` from the first up to the last. */
function difference(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  [top, bottom]: readonly [number, number],
  [left, right]: readonly [number, number] = [0, width]
) {
  let sum = 0;
  for (let y = top; y < bottom; y++) {
    for (let index = (y * width + left) * 4; index < (y * width + right) * 4; index++) {
      sum += Math.abs(a[index]! - b[index]!);
    }
  }

  return sum / ((right - left) * (bottom - top) * 3);
}

/** Mean lightness of a preview where the stroke lies. */
function lightness(mode: BlendMode, linear = false) {
  return difference(blendPreview(mode, linear), new Uint8ClampedArray(width * height * 4), strokeRows) - 85;
}

it.each([
  ['encoded colors', false],
  ['linear light', true]
])('keeps the ball as it was around the stroke, and shows every mode apart from every other in %s', (_, linear) => {
  const previews = blendModeCatalog.map(({ id }) => ({ id, image: blendPreview(id, linear) }));
  const [normal] = previews;
  for (const { id, image } of previews) {
    expect(image).toHaveLength(width * height * 4);
    expect(difference(image, normal!.image, [0, 36]), id).toBe(0);
    expect(difference(image, normal!.image, [140, height]), id).toBe(0);
  }

  for (const [index, a] of previews.entries()) {
    for (const b of previews.slice(index + 1)) {
      // Dissolve is Normal but for the grain of the stroke's faint end.
      const grain = a.id === 'normal' && b.id === 'dissolve';
      const apart = difference(a.image, b.image, strokeRows, grain ? strokeEnd : undefined);
      expect(apart, `${a.id} and ${b.id}`).toBeGreaterThan(4);
    }
  }
});

it('blends as the canvas does, in encoded colors and in linear light', () => {
  expect(lightness('multiply')).toBeLessThan(lightness('normal') - 15);
  expect(lightness('screen')).toBeGreaterThan(lightness('normal') + 15);
  expect(lightness('overlay', true)).not.toBeCloseTo(lightness('overlay'), 0);
});
