import { expect, it } from 'vitest';
import { plateContour } from './plateContour';

const box = { left: 20, top: 20, width: 44, height: 44 };
const view = { width: 300, height: 300 };

it('traces a fractional union once and rounds both step directions', () => {
  const d = plateContour([box, { ...box, left: 56.25, height: 80 }], 36, false);
  expect(d.match(/M/g)).toHaveLength(1);
  expect(d.match(/A /g)).toHaveLength(6);
  expect(d).toContain('0 0 0');
  expect(d).toContain('0 0 1');
  expect(d).not.toMatch(/NaN|Infinity/);
});

it('uses the same path for holes and squircle corners', () => {
  const d = plateContour([box], 36, true, [{ left: 26, top: 26, width: 32, height: 32 }]);
  expect(d.match(/M/g)).toHaveLength(2);
  expect(d.match(/ L /g)!.length).toBeGreaterThan(150);
  expect(d).not.toContain(' A ');
});

it.each(['top', 'left', 'right', 'bottom'])('joins sub-cell gaps only along the %s wall', (side) => {
  const x = side === 'left' ? 0 : side === 'right' ? 256 : 20;
  const y = side === 'top' ? 0 : side === 'bottom' ? 256 : 20;
  const first = { ...box, left: x, top: y };
  const second = (gap: number) => ({
    ...first,
    ...(side === 'top' || side === 'bottom' ? { left: x + 44 + gap } : { top: y + 44 + gap })
  });
  const count = (gap: number) => plateContour([first, second(gap)], 36, false, [], view).match(/A /g)?.length;
  expect(count(0)).toBe(4);
  expect(count(35.7)).toBe(4);
  expect(count(36)).toBe(8);
});

it('clamps opposing turns on a very short step and leaves untouched screen corners clear', () => {
  const d = plateContour(
    [
      { ...box, top: 0, left: 0 },
      { ...box, top: 0, left: 40, height: 45 }
    ],
    36,
    false,
    [],
    view
  );
  expect(d).toContain('A 0.5 0.5');
  expect(d).not.toContain('NaN');
  expect(plateContour([], 36, false, [], view)).toBe('');
});

it('omits collinear vertices on 3+ column free islands so round mode never draws semicircle bulges', () => {
  const threeWide = [
    { left: 294, top: 294, width: 44, height: 44 },
    { left: 330, top: 294, width: 44, height: 44 },
    { left: 366, top: 294, width: 44, height: 44 }
  ];
  const d = plateContour(threeWide, 36, false);
  expect(d.match(/A /g)).toHaveLength(4);
  expect(d).not.toContain('0 0 0');

  const lIsland = [
    ...threeWide,
    { left: 294, top: 330, width: 44, height: 44 },
    { left: 294, top: 366, width: 44, height: 44 }
  ];
  const lPath = plateContour(lIsland, 36, false);
  expect(lPath.match(/A /g)).toHaveLength(6);
  expect(lPath.match(/0 0 0/g)).toHaveLength(1);
  expect(lPath.match(/0 0 1/g)).toHaveLength(5);
});

it('bridges sub-cell wall gaps even with floating-point coordinate drift', () => {
  const first = { left: 1e-13, top: 20, width: 44, height: 44 };
  const second = { left: 1e-13, top: 99, width: 44, height: 44 };
  const d = plateContour([first, second], 36, false, [], view);
  expect(d.match(/A /g)).toHaveLength(4);
});

it('gives the canvas corner in a notch the radius of the tile beside it, and an outward corner the plate radius', () => {
  // A 32 px cell: plates have 18 / 44 of it, tiles 6 px less. Two parts at the left wall, the lower one a cell wider.
  const plate = (18 * 32) / 44;
  const tile = plate - 6;
  const wide = { left: 0, top: 100, width: 116, height: 44 };
  const arcs = [
    ...plateContour([{ left: 0, top: 20, width: 80, height: 80 }, wide], 36, false, [], view).matchAll(/A ([\d.]+)/g)
  ].map(([, r]) => Number(r));
  const inward = arcs.filter((r) => Math.abs(r - tile) < 0.01);
  const outward = arcs.filter((r) => Math.abs(r - plate) < 0.01);

  // The canvas turns in at the step and where the plate leaves the wall above and below.
  expect(inward).toHaveLength(3);
  expect(outward).toHaveLength(3);
});

it('splits a step too short for both corners so that the small one keeps its radius', () => {
  const steps = [
    { left: 0, top: 20, width: 80, height: 80 },
    { left: 0, top: 100, width: 98, height: 80 }
  ];
  const arcs = [...plateContour(steps, 36, false, [], view).matchAll(/A ([\d.]+)/g)].map(([, r]) => Number(r));
  const tile = (18 * 32) / 44 - 6;
  expect(arcs.some((r) => Math.abs(r - (18 - tile)) < 0.01)).toBe(true);
});

it('keeps a hole inside its tile, so that the tile covers the smoothed edge of the plate', () => {
  const tile = { left: 26, top: 26, width: 68, height: 68 };
  const hole = plateContour([{ left: 20, top: 20, width: 80, height: 80 }], 36, true, [tile]).split('Z')[1]!;
  const numbers = hole.match(/[\d.]+/g)!.map(Number);
  expect(Math.min(...numbers)).toBe(27);
  expect(Math.max(...numbers)).toBe(93);
});
