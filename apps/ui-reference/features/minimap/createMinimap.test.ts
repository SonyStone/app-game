import { describe, expect, it } from 'vitest';
import { createMinimap, type MinimapOptions, type Point } from './createMinimap';

function setup(overrides: Partial<MinimapOptions> = {}) {
  let center = { x: 50, y: 50 };
  const options: MinimapOptions = {
    bounds: () => ({ left: 0, right: 100, bottom: 0, top: 100 }),
    corners: () => [
      { x: center.x - 10, y: center.y - 10 },
      { x: center.x + 10, y: center.y - 10 },
      { x: center.x + 10, y: center.y + 10 },
      { x: center.x - 10, y: center.y + 10 }
    ],
    size: () => ({ width: 200, height: 100 }),
    onCenter: (point) => {
      center = point;
    },
    ...overrides
  };
  return { map: createMinimap(options), center: () => center };
}

describe('createMinimap', () => {
  it('letterboxes, respects physical page aspect and round-trips an inverted Y axis', () => {
    const { map } = setup({ aspect: () => 2, invertedY: true });
    expect(map.transform()).toEqual({ x: 0, y: 100, scaleX: 2, scaleY: -1 });
    expect(map.toOverview({ x: 25, y: 80 })).toEqual({ x: 50, y: 20 });
    expect(map.toWorld({ x: 50, y: 20 })).toEqual({ x: 25, y: 80 });
    expect(setup().map.toOverview({ x: 0, y: 0 })).toEqual({ x: 50, y: 0 });
  });

  it('handles bounds with a nonzero origin and changing overview size', () => {
    let width = 100;
    const { map } = setup({
      bounds: () => ({ left: -20, right: 80, bottom: 10, top: 60 }),
      size: () => ({ width, height: 100 })
    });
    expect(map.toOverview({ x: -20, y: 10 })).toEqual({ x: 0, y: 25 });
    width = 200;
    expect(map.toOverview({ x: 80, y: 60 })).toEqual({ x: 200, y: 100 });
  });

  it('keeps a rotated view as a quad and clips at the actual polygon intersections', () => {
    const corners: Point[] = [
      { x: 50, y: -10 },
      { x: 110, y: 50 },
      { x: 50, y: 110 },
      { x: -10, y: 50 }
    ];
    const { map } = setup({ corners: () => corners, size: () => ({ width: 100, height: 100 }) });
    expect(map.marker()).toHaveLength(8);
    expect(map.marker()).toContainEqual({ x: 60, y: 0 });
    expect(map.marker()).toContainEqual({ x: 100, y: 40 });
    expect(map.marker().every((p) => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100)).toBe(true);
    const inner = setup({
      corners: () => corners.map((p) => ({ x: 50 + (p.x - 50) / 2, y: 50 + (p.y - 50) / 2 })),
      size: () => ({ width: 100, height: 100 })
    });
    expect(inner.map.marker()).toEqual([
      { x: 50, y: 20 },
      { x: 80, y: 50 },
      { x: 50, y: 80 },
      { x: 20, y: 50 }
    ]);
  });

  it('returns no marker when the viewport misses the document', () => {
    expect(
      setup({
        corners: () => [
          { x: 200, y: 200 },
          { x: 220, y: 200 },
          { x: 220, y: 220 },
          { x: 200, y: 220 }
        ]
      }).map.marker()
    ).toEqual([]);
  });

  it('jumps, clamps overscroll and centers the document for keyboard activation', () => {
    const { map, center } = setup();
    map.jump({ x: 120, y: 25 });
    expect(center()).toEqual({ x: 70, y: 25 });
    map.jump({ x: -100, y: 500 });
    expect(center()).toEqual({ x: 0, y: 100 });
    map.reset();
    expect(center()).toEqual({ x: 50, y: 50 });
  });

  it('keeps the marker grab offset, isolates pointers, and ends or cancels drags', () => {
    const { map, center } = setup();
    map.begin(1, { x: 105, y: 55 }, true);
    expect(center()).toEqual({ x: 50, y: 50 });
    map.begin(2, { x: 70, y: 20 }, false);
    map.move(2, { x: 80, y: 30 });
    map.end(2);
    expect(center()).toEqual({ x: 50, y: 50 });
    map.move(1, { x: 115, y: 65 });
    expect(center()).toEqual({ x: 60, y: 60 });
    map.end(1);
    map.move(1, { x: 120, y: 70 });
    expect(center()).toEqual({ x: 60, y: 60 });
    map.begin(3, { x: 75, y: 25 }, false);
    expect(center()).toEqual({ x: 25, y: 25 });
    map.cancel();
    map.move(3, { x: 100, y: 50 });
    expect(center()).toEqual({ x: 25, y: 25 });
  });

  it('ignores navigation before layout has a usable size', () => {
    const { map, center } = setup({ size: () => ({ width: 0, height: 0 }) });
    map.jump({ x: 10, y: 10 });
    map.begin(1, { x: 10, y: 10 }, false);
    expect(center()).toEqual({ x: 50, y: 50 });
    expect(map.toWorld({ x: 0, y: 0 })).toBeUndefined();
  });
});
