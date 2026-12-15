/** Constructs an immutable, increasing piecewise-linear mapping with an exact inverse. */
export function createPiecewiseScale(options: {
  /** At least two finite points, strictly increasing in both coordinates, spanning positions 0–1. */
  breakpoints: readonly (readonly [position: number, value: number])[];
  /** Positive finite value increment, anchored at zero; defaults to 1. */
  step?: number;
}) {
  const points = options.breakpoints.map(([position, value]) => [position, value] as const);
  const step = options.step ?? 1;

  if (points.length < 2 || points[0]![0] !== 0 || points.at(-1)![0] !== 1) {
    throw new RangeError('Breakpoints must span positions 0 to 1 with at least two points.');
  }

  if (!Number.isFinite(step) || step <= 0) {
    throw new RangeError('Step must be positive and finite.');
  }

  points.forEach(([position, value], index) => {
    const previous = points[index - 1];

    if (
      !Number.isFinite(position) ||
      !Number.isFinite(value) ||
      (previous && (position <= previous[0] || value <= previous[1]))
    ) {
      throw new RangeError('Positions and values must be finite and strictly increasing.');
    }
  });

  const min = points[0]![1];
  const max = points.at(-1)![1];

  /** Clamps and rounds a value to a zero-anchored step, then clamps again to stay within the endpoints. */
  function snap(value: number) {
    const clamped = clamp(value, min, max);
    return clamp(Number((Math.round(clamped / step) * step).toPrecision(15)), min, max);
  }

  return {
    min,
    max,
    step,
    /** Maps position to an unrounded value; out-of-range positions clamp to the endpoints. */
    valueAt: (position: number) => interpolate(points, position, 0),
    /** Maps a value to position without rounding, so typed fractional values retain their position. */
    positionAt: (value: number) => interpolate(points, value, 1),
    /** Maps position to a rounded, clamped value for slider input. */
    snapAt: (position: number) => snap(interpolate(points, position, 0)),
    snap
  };
}

/** Interpolates either direction; NaN is rejected while infinities clamp like other out-of-range inputs. */
function interpolate(points: readonly (readonly [number, number])[], input: number, axis: 0 | 1) {
  const other = axis === 0 ? 1 : 0;
  const clamped = clamp(input, points[0]![axis], points.at(-1)![axis]);
  const end = points.findIndex((point) => point[axis] >= clamped);

  if (end === 0) {
    return points[0]![other];
  }

  const start = points[end - 1]!;
  const finish = points[end]!;
  return start[other] + ((clamped - start[axis]) / (finish[axis] - start[axis])) * (finish[other] - start[other]);
}

function clamp(value: number, min: number, max: number) {
  if (Number.isNaN(value)) {
    throw new RangeError('Scale input must not be NaN.');
  }

  return Math.max(min, Math.min(max, value));
}
