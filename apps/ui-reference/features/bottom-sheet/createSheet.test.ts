import { expect, it } from 'vitest';
import { chooseSheetStop } from './createSheet';

const stops = [60, 200, 380] as const;

it('chooses the nearest stop on a slow release, breaking ties downward', () => {
  expect(chooseSheetStop(90, stops, 0)).toBe(60);
  expect(chooseSheetStop(170, stops, 0.3)).toBe(200);
  expect(chooseSheetStop(290, stops, -0.3)).toBe(200);
});

it('uses the adjacent stop in the fling direction instead of the nearest', () => {
  expect(chooseSheetStop(90, stops, 0.31)).toBe(200);
  expect(chooseSheetStop(170, stops, -0.31)).toBe(60);
  expect(chooseSheetStop(220, stops, 2)).toBe(380);
  expect(chooseSheetStop(350, stops, -2)).toBe(200);
});

it("keeps Paint's four pixel resting slack around a detent", () => {
  expect(chooseSheetStop(204, stops, 1)).toBe(200);
  expect(chooseSheetStop(196, stops, -1)).toBe(200);
  expect(chooseSheetStop(205, stops, 1)).toBe(380);
  expect(chooseSheetStop(195, stops, -1)).toBe(60);
});

it('clamps outside the stops and handles a single detent', () => {
  expect(chooseSheetStop(500, stops, 1)).toBe(380);
  expect(chooseSheetStop(-50, stops, -1)).toBe(60);
  expect(chooseSheetStop(100, [60], 0)).toBe(60);
});
