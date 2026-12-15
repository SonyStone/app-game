import { createRoot, flush } from 'solid-js';
import { expect, it } from 'vitest';
import { createDragAdjust } from './createDragAdjust';

it('doubles every 120 px and halves leftwards while updating opacity independently', () => {
  const { adjust, read, dispose } = setup();
  adjust.begin({ x: 100, y: 100 }, 1);
  adjust.move({ x: 220, y: 50 }, 1);
  expect(read()).toEqual({ x: 64, y: 0.85 });
  adjust.move({ x: -20, y: 150 }, 1);
  expect(read()).toEqual({ x: 16, y: 0.45 });
  dispose();
});

it('restores the anchor snapshot even after crossing both clamps', () => {
  const { adjust, read, dispose } = setup();
  adjust.begin({ x: 0, y: 0 }, 1);
  adjust.move({ x: 10000, y: -10000 }, 1);
  expect(read()).toEqual({ x: 256, y: 1 });
  adjust.move({ x: -10000, y: 10000 }, 1);
  expect(read()).toEqual({ x: 1, y: 0.01 });
  adjust.move({ x: 0, y: 0 }, 1);
  expect(read()).toEqual({ x: 32, y: 0.65 });
  dispose();
});

it('ignores foreign contacts and retains values on end, then snapshots the next drag', () => {
  const { adjust, read, dispose } = setup();
  adjust.begin({ x: 0, y: 0 }, 1);
  expect(adjust.begin({ x: 20, y: 20 }, 2)).toBe(false);
  adjust.move({ x: 120, y: -50 }, 2);
  adjust.end(2);
  flush();
  expect(adjust.anchor()).toEqual({ x: 0, y: 0 });
  expect(read()).toEqual({ x: 32, y: 0.65 });
  adjust.move({ x: 120, y: -50 }, 1);
  adjust.end(1);
  flush();
  expect(adjust.anchor()).toBeUndefined();
  adjust.move({ x: 999, y: 999 }, 1);
  expect(read()).toEqual({ x: 64, y: 0.85 });
  adjust.begin({ x: 20, y: 20 }, 2);
  adjust.move({ x: 140, y: 20 }, 2);
  expect(read()).toEqual({ x: 128, y: 0.85 });
  dispose();
});

it('rounds output without accumulating error across fractional moves', () => {
  const { adjust, read, dispose } = setup();
  adjust.begin({ x: 0, y: 0 }, 1);
  for (let y = 0; y >= -25; y -= 0.5) {
    adjust.move({ x: 1, y }, 1);
  }
  expect(read()).toEqual({ x: 32, y: 0.75 });
  dispose();
});

function setup() {
  let values = { x: 32, y: 0.65 };
  return createRoot((dispose) => ({
    dispose,
    read: () => values,
    adjust: createDragAdjust({
      axes: {
        x: { value: () => values.x, min: 1, max: 256, step: 1 },
        y: { value: () => values.y, min: 0.01, max: 1, step: 0.01 }
      },
      scale: { x: { kind: 'exponential', pixels: 120 }, y: { kind: 'linear', pixels: -250 } },
      onChange: (next) => {
        values = next;
      }
    })
  }));
}
