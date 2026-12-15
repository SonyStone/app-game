import { createRoot, flush } from 'solid-js';
import { describe, expect, it } from 'vitest';
import { createCurvePoints } from './createCurvePoints';

/** Run model commands under an owner and flush before observing published state. */
function check(run: (model: ReturnType<typeof createCurvePoints>) => void) {
  let model!: ReturnType<typeof createCurvePoints>;
  const dispose = createRoot((dispose) => {
    model = createCurvePoints();
    return dispose;
  });
  try {
    run(model);
  } finally {
    dispose();
  }
}

describe('pressure point editing', () => {
  it('inserts on the current curve and supports multiple commands before a flush', () =>
    check((model) => {
      expect(model.insert(0.5)).toBe(1);
      model.move(1, { x: 0.5, y: 0.8 });
      expect(model.map(0.5)).toBeCloseTo(0.8);
      flush();
      expect(model.curve().points[1]).toEqual({ x: 0.5, y: 0.8 });
    }));
  it('keeps points apart and output monotonic without interpolation overshoot', () =>
    check((model) => {
      model.insert(0.5);
      model.insert(0.75);
      model.move(1, { x: 1, y: 1 });
      flush();
      expect(model.curve().points[1]).toEqual({ x: 0.73, y: 0.75 });
      const outputs = Array.from({ length: 1001 }, (_, i) => model.map(i / 1000));
      expect(outputs.every((value, i) => value >= 0 && value <= 1 && (i === 0 || value >= outputs[i - 1]!))).toBe(true);
    }));
  it('moves endpoints in both axes and keeps output constant beyond their inputs', () =>
    check((model) => {
      model.move(0, { x: 0.2, y: 0.1 });
      model.move(1, { x: 0.8, y: 0.9 });
      expect(model.map(0)).toBe(0.1);
      expect(model.map(1)).toBe(0.9);
      model.remove(0);
      model.remove(1);
      flush();
      expect(model.curve().points).toEqual([
        { x: 0.2, y: 0.1 },
        { x: 0.8, y: 0.9 }
      ]);
    }));
  it('rejects crowded, invalid and excess insertions and resets after removal', () =>
    check((model) => {
      expect(model.insert(NaN)).toBeUndefined();
      expect(model.insert(0.01)).toBeUndefined();
      for (const raw of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]) {
        model.insert(raw);
      }
      expect(model.insert(0.8)).toBeUndefined();
      model.remove(3);
      flush();
      expect(model.curve().points).toHaveLength(7);
      model.reset();
      flush();
      expect(model.curve().points).toEqual([
        { x: 0, y: 0 },
        { x: 1, y: 1 }
      ]);
    }));
});
