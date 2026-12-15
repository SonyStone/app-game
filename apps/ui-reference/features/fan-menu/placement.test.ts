import { expect, it } from 'vitest';
import { placementAt, placementPoint } from './placement';
const view = { width: 240, height: 240 };

it('keeps fractional edge and corner placements across resizing and collapsed tracks', () => {
  const place = placementAt({ x: -100, y: 500 }, view);
  expect(place).toEqual({ x: 0, y: 1 });
  expect(placementPoint(place, { width: 500, height: 300 })).toEqual({ x: 30, y: 270 });
  expect(placementAt({ x: 0, y: 0 }, { width: 20, height: 20 })).toEqual({ x: 0.5, y: 0.5 });
  expect(placementPoint(place, { width: 20, height: 20 })).toEqual({ x: 10, y: 10 });
});
