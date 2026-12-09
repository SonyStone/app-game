import { expect, it } from 'vitest';
import { hexToWheel, maxChroma, wheelToHex } from './oklch';

it('round-trips sRGB colors through the wheel', () => {
  for (const hex of ['#ff0000', '#00e85d', '#167bd7', '#ffce32', '#808080', '#000000', '#ffffff', '#344b66']) {
    expect(wheelToHex(hexToWheel(hex))).toBe(hex);
  }
});

it('measures OKLab lightness and keeps it while the hue turns', () => {
  expect(hexToWheel('#ffffff').l).toBeCloseTo(1, 4);
  expect(hexToWheel('#000000').l).toBeCloseTo(0, 4);
  // Pure red is at OKLCH hue 29° and is the most saturated red at its lightness.
  const red = hexToWheel('#ff0000');
  expect(red.h).toBeCloseTo(29.2, 0);
  expect(red.s).toBeCloseTo(1, 3);

  const turned = hexToWheel(wheelToHex({ ...red, h: red.h + 120, s: 0.5 }));
  expect(turned.l).toBeCloseTo(red.l, 2);
});

it('keeps the previous hue for grays and finds no chroma at black or white', () => {
  expect(hexToWheel('#808080', { l: 0.5, s: 0.4, h: 200 })).toMatchObject({ s: 0, h: 200 });
  expect(maxChroma(0, 100)).toBe(0);
  expect(maxChroma(1, 100)).toBe(0);
  expect(maxChroma(0.7, 264)).toBeLessThan(maxChroma(0.45, 264));
});
