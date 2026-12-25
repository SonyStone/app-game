import { maxCurvePoints } from '@app-game/paint-core/adjustments';

/** Points of a tone curve as input and output, 0 to 255, by rising input. */
export type TonePoints = [input: number, output: number][];

/** Levels between neighboring points at least, so that both can be taken. */
const gap = 4;

/** `points` with one more at `at`, and its index; undefined when the curve is full or a point is too near. */
export function addTonePoint(
  points: TonePoints,
  at: readonly [number, number]
): { points: TonePoints; index: number } | undefined {
  const input = level(at[0]);
  if (points.length >= maxCurvePoints || points.some(([other]) => Math.abs(other - input) < gap)) {
    return undefined;
  }

  const next = [...points, [input, level(at[1])] as TonePoints[number]].sort((a, b) => a[0] - b[0]);
  return { points: next, index: next.findIndex(([other]) => other === input) };
}

/** `points` with point `index` moved to `to`, kept between its neighbors. */
export function moveTonePoint(points: TonePoints, index: number, to: readonly [number, number]): TonePoints {
  const least = index > 0 ? points[index - 1]![0] + gap : 0;
  const most = index < points.length - 1 ? points[index + 1]![0] - gap : 255;
  const input = Math.max(least, Math.min(most, level(to[0])));
  return points.map((point, at) => (at === index ? [input, level(to[1])] : point));
}

/** `points` without inner point `index`; the ends stay. */
export function removeTonePoint(points: TonePoints, index: number): TonePoints {
  return index > 0 && index < points.length - 1 ? points.filter((_, at) => at !== index) : points;
}

/**
 * The curve through `points` for drawing, one output for each input from 0 to 255: a natural cubic spline, level
 * beyond the ends, as the codec computes it for the canvas.
 */
export function toneLevels(points: TonePoints): number[] {
  const count = points.length;
  const second = Array<number>(count).fill(0);
  const diagonal = Array<number>(count).fill(0);
  const right = Array<number>(count).fill(0);
  const x = (index: number) => points[index]![0];
  const y = (index: number) => points[index]![1];
  for (let index = 1; index < count - 1; index++) {
    const before = x(index) - x(index - 1);
    const after = x(index + 1) - x(index);
    diagonal[index] = 2 * (before + after);
    right[index] = 6 * ((y(index + 1) - y(index)) / after - (y(index) - y(index - 1)) / before);
    if (index > 1) {
      const factor = before / diagonal[index - 1]!;
      diagonal[index]! -= factor * before;
      right[index]! -= factor * right[index - 1]!;
    }
  }

  for (let index = count - 2; index > 0; index--) {
    second[index] = (right[index]! - (x(index + 1) - x(index)) * second[index + 1]!) / diagonal[index]!;
  }

  return Array.from({ length: 256 }, (_, input) => {
    const at = Math.max(x(0), Math.min(x(count - 1), input));
    let index = 0;
    while (index < count - 2 && at > x(index + 1)) {
      index++;
    }

    const width = x(index + 1) - x(index);
    const a = (x(index + 1) - at) / width;
    const b = 1 - a;
    const bend = ((a ** 3 - a) * second[index]! + (b ** 3 - b) * second[index + 1]!) * (width ** 2 / 6);
    return Math.max(0, Math.min(255, a * y(index) + b * y(index + 1) + bend));
  });
}

function level(value: number) {
  return Math.max(0, Math.min(255, Math.round(value)));
}
