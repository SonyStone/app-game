import { expect, it } from 'vitest';
import { maxPresentedReadbackBytes, presentedReadbackBytes, presentedReadbackFits } from './debugProtocol';

it('rejects a presented readback whose RGBA bytes exceed the budget', () => {
  expect(presentedReadbackBytes(2, 2)).toBe(16);
  expect(presentedReadbackFits(2, 2)).toBe(true);

  const pixels = maxPresentedReadbackBytes / 4;
  expect(presentedReadbackFits(pixels, 1)).toBe(true);
  expect(presentedReadbackFits(pixels + 1, 1)).toBe(false);
  expect(presentedReadbackFits(5120, 4096)).toBe(false);
  expect(presentedReadbackFits(Number.NaN, 1)).toBe(false);
  expect(presentedReadbackFits(-1, 1)).toBe(false);
});
