import { describe, expect, it } from 'vitest';
import { createPiecewiseScale } from './createPiecewiseScale';

const breakpoints = [
  [0, 1],
  [0.505, 102],
  [0.75, 200],
  [0.9, 500],
  [1, 5000]
] as const;

describe('createPiecewiseScale', () => {
  it('preserves Photoshop breakpoints and interpolates each segment', () => {
    const scale = createPiecewiseScale({ breakpoints });
    for (const [position, value] of breakpoints) {
      expect(scale.valueAt(position)).toBe(value);
      expect(scale.positionAt(value)).toBe(position);
    }
    expect(scale.valueAt(0.25)).toBeCloseTo(51);
    expect(scale.valueAt(0.95)).toBeCloseTo(2750);
  });

  it('is monotonic and round trips both directions before snapping', () => {
    const scale = createPiecewiseScale({ breakpoints, step: 0.1 });
    let previous = 0;
    for (let index = 0; index <= 1000; index += 1) {
      const position = index / 1000;
      const value = scale.valueAt(position);
      expect(value).toBeGreaterThan(previous);
      expect(scale.positionAt(value)).toBeCloseTo(position, 12);
      const typed = 1 + position * 4999;
      expect(scale.valueAt(scale.positionAt(typed))).toBeCloseTo(typed, 10);
      previous = value;
    }
  });

  it('rounds fractional steps without binary display noise and clamps after rounding', () => {
    const scale = createPiecewiseScale({ breakpoints, step: 0.1 });
    expect(scale.snap(12.34)).toBe(12.3);
    expect(scale.snapAt(scale.positionAt(12.34))).toBe(12.3);
    const uneven = createPiecewiseScale({
      breakpoints: [
        [0, 1],
        [1, 10]
      ],
      step: 3
    });
    expect(uneven.snapAt(-1)).toBe(1);
    expect(uneven.snapAt(2)).toBe(9);
    const overshoot = createPiecewiseScale({
      breakpoints: [
        [0, 1],
        [1, 10]
      ],
      step: 6
    });
    expect(overshoot.snapAt(1)).toBe(10);
    expect(scale.valueAt(-Infinity)).toBe(1);
    expect(scale.valueAt(Infinity)).toBe(5000);
    expect(scale.positionAt(-10)).toBe(0);
    expect(scale.positionAt(6000)).toBe(1);
    expect(() => scale.valueAt(NaN)).toThrow(RangeError);
  });

  it('rejects ambiguous, nonfinite or incomplete curves and invalid steps', () => {
    for (const points of [
      [],
      [[0, 1]],
      [
        [0.1, 1],
        [1, 10]
      ],
      [
        [0, 1],
        [0.9, 10]
      ],
      [
        [0, 1],
        [0, 2],
        [1, 3]
      ],
      [
        [0, 1],
        [0.5, 1],
        [1, 3]
      ],
      [
        [0, 3],
        [1, 1]
      ],
      [
        [0, 1],
        [1, Infinity]
      ]
    ] satisfies [number, number][][]) {
      expect(() => createPiecewiseScale({ breakpoints: points })).toThrow(RangeError);
    }
    for (const step of [0, -1, NaN, Infinity]) {
      expect(() => createPiecewiseScale({ breakpoints, step })).toThrow(RangeError);
    }
  });

  it('copies caller-owned breakpoints', () => {
    const points: [number, number][] = [
      [0, 1],
      [1, 10]
    ];
    const scale = createPiecewiseScale({ breakpoints: points });
    points[1]![1] = 100;
    expect(scale.valueAt(1)).toBe(10);
  });
});
