import { createRoot, flush } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { createViewport, screenToWorld, wheelPixels, worldToScreen, type Point } from './createViewport';

function setup(run: (viewport: ReturnType<typeof createViewport>) => void) {
  let dispose = () => {};
  const viewport = createRoot((stop) => {
    dispose = stop;
    return createViewport({
      size: () => ({ width: 400, height: 300 }),
      bounds: { x: 10, y: 20, width: 200, height: 150 }
    });
  });
  try {
    viewport.actualSize();
    flush();
    run(viewport);
  } finally {
    dispose();
  }
}

function near(actual: Point, expected: Point) {
  expect(actual.x).toBeCloseTo(expected.x);
  expect(actual.y).toBeCloseTo(expected.y);
}

describe('viewport anchors', () => {
  it('inverts rotated and translated coordinates', () => {
    const view = { x: -80, y: 43, scale: 2.7, rotation: 1.2 };
    near(screenToWorld(view, worldToScreen(view, { x: 23, y: -41 })), { x: 23, y: -41 });
  });

  it('holds the cursor anchor through both scale clamps', () =>
    setup((v) => {
      const cursor = { x: 73, y: 190 };
      const anchor = screenToWorld(v.view(), cursor);
      for (const [factor, scale] of [
        [1000, 8],
        [0.00001, 0.05],
        [0.1, 0.05]
      ]) {
        v.zoomAt(factor!, cursor);
        flush();
        expect(v.view().scale).toBe(scale);
        near(worldToScreen(v.view(), anchor), cursor);
      }
    }));

  it('keeps the initial world midpoint under the moving, scaled, rotated pair', () =>
    setup((v) => {
      const anchor = screenToWorld(v.view(), { x: 100, y: 100 });
      v.begin(1, { x: 50, y: 100 });
      v.begin(2, { x: 150, y: 100 });
      v.move(1, { x: 120, y: 20 });
      flush();
      v.move(2, { x: 120, y: 220 });
      flush();
      expect(v.view().scale).toBeCloseTo(2);
      expect(v.view().rotation).toBeCloseTo(Math.PI / 2);
      near(worldToScreen(v.view(), anchor), { x: 120, y: 120 });
    }));

  it('rebases one-to-two-to-one fingers without a jump', () =>
    setup((v) => {
      v.begin(1, { x: 50, y: 100 });
      v.move(1, { x: 70, y: 120 });
      flush();
      const before = v.view();
      v.begin(2, { x: 160, y: 120 });
      v.move(2, { x: 160, y: 120 });
      flush();
      expect(v.view()).toEqual(before);
      v.move(2, { x: 200, y: 140 });
      flush();
      const pinched = v.view();
      v.end(2);
      v.move(1, { x: 70, y: 120 });
      flush();
      near(v.view(), pinched);
      expect(v.view().scale).toBe(pinched.scale);
      expect(v.view().rotation).toBe(pinched.rotation);
      v.move(1, { x: 90, y: 130 });
      flush();
      near(v.view(), { x: pinched.x + 20, y: pinched.y + 10 });
      expect(v.view().scale).toBe(pinched.scale);
      expect(v.view().rotation).toBe(pinched.rotation);
    }));

  it('ignores unrelated IDs and ends all navigation on cancel', () =>
    setup((v) => {
      v.begin(1, { x: 50, y: 50 });
      const before = v.view();
      v.move(99, { x: 300, y: 300 });
      v.end(99);
      v.cancel();
      v.move(1, { x: 300, y: 300 });
      flush();
      expect(v.view()).toEqual(before);
    }));

  it('handles coincident fingers without NaN', () =>
    setup((v) => {
      v.begin(1, { x: 20, y: 20 });
      v.begin(2, { x: 20, y: 20 });
      v.move(2, { x: 40, y: 40 });
      flush();
      expect(Object.values(v.view()).every(Number.isFinite)).toBe(true);
    }));

  it('normalizes pixel, line and page wheel deltas', () => {
    expect(wheelPixels(2, 0, 300)).toBe(2);
    expect(wheelPixels(2, 1, 300)).toBe(66);
    expect(wheelPixels(2, 2, 300)).toBe(600);
  });
});
