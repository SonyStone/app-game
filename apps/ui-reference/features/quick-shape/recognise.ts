/** A sample in canvas CSS pixels; pressure does not affect recognition. */
export type Point = { x: number; y: number };

/** The small recogniser supports lines and initially axis-aligned ellipses. */
export type Shape =
  | { kind: 'line'; start: Point; end: Point }
  | { kind: 'ellipse'; center: Point; rx: number; ry: number; rotation: number };

/** Fits a line or closed ellipse, leaving small strokes and unrelated scribbles untouched. */
export function recognise(stroke: readonly Point[]): Shape | undefined {
  if (stroke.length < 2 || stroke.some((p) => !Number.isFinite(p.x + p.y))) {
    return undefined;
  }

  const left = Math.min(...stroke.map((p) => p.x));
  const right = Math.max(...stroke.map((p) => p.x));
  const top = Math.min(...stroke.map((p) => p.y));
  const bottom = Math.max(...stroke.map((p) => p.y));
  const size = Math.hypot(right - left, bottom - top);
  if (size < 24) {
    return undefined;
  }

  // Equal arc-length sampling prevents a long pause at one point biasing the fit.
  const path = resample(stroke, size / 40);
  const start = path[0]!;
  const end = path.at(-1)!;
  const chord = distance(start, end);
  const length = path.slice(1).reduce((sum, p, i) => sum + distance(path[i]!, p), 0);
  if (chord > 0 && length <= chord * 1.2) {
    const errors = path.map(
      (p) => Math.abs((end.x - start.x) * (start.y - p.y) - (start.x - p.x) * (end.y - start.y)) / chord
    );
    if (accepts(errors, chord, 0.05, 0.02)) {
      return { kind: 'line', start, end };
    }
  }

  const rx = (right - left) / 2;
  const ry = (bottom - top) / 2;
  if (path.length < 12 || distance(start, end) > size * 0.17 || length < size * 1.5 || Math.min(rx, ry) < 4) {
    return undefined;
  }

  const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const errors = path.map(
    (p) => Math.abs(Math.hypot((p.x - center.x) / rx, (p.y - center.y) / ry) - 1) * Math.min(rx, ry)
  );
  const sectors = new Set(
    path.map(
      (p) => Math.floor((Math.atan2((p.y - center.y) / ry, (p.x - center.x) / rx) + Math.PI) / (Math.PI / 4)) % 8
    )
  );
  if (sectors.size === 8 && accepts(errors, size, 0.08, 0.03)) {
    return { kind: 'ellipse', center, rx, ry, rotation: 0 };
  }

  return undefined;
}

/** Rotates and scales about a line's start or an ellipse's center; constraints use 15° steps or a circle. */
export function adjustShape(base: Shape, from: Point, to: Point, constrain: boolean): Shape {
  const pivot = base.kind === 'line' ? base.start : base.center;
  const reach = distance(pivot, from);
  const scale = reach > 1e-9 ? distance(pivot, to) / reach : 1;
  const turn =
    reach > 1e-9 ? Math.atan2(to.y - pivot.y, to.x - pivot.x) - Math.atan2(from.y - pivot.y, from.x - pivot.x) : 0;
  if (base.kind === 'line') {
    let angle = Math.atan2(base.end.y - pivot.y, base.end.x - pivot.x) + turn;
    if (constrain) {
      angle = Math.round(angle / (Math.PI / 12)) * (Math.PI / 12);
    }

    const length = distance(base.start, base.end) * scale;
    return { ...base, end: { x: pivot.x + length * Math.cos(angle), y: pivot.y + length * Math.sin(angle) } };
  }

  const radius = (base.rx + base.ry) / 2;
  return {
    ...base,
    rx: (constrain ? radius : base.rx) * scale,
    ry: (constrain ? radius : base.ry) * scale,
    rotation: base.rotation + turn
  };
}

function accepts(errors: number[], size: number, max: number, rms: number) {
  return (
    Math.max(...errors) <= size * max &&
    Math.sqrt(errors.reduce((sum, n) => sum + n * n, 0) / errors.length) <= size * rms
  );
}

function distance(a: Point, b: Point) {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function resample(points: readonly Point[], spacing: number) {
  const result = [points[0]!];
  let carried = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const length = distance(a, b);
    let offset = spacing - carried;
    while (offset <= length && length > 0) {
      result.push({ x: a.x + ((b.x - a.x) * offset) / length, y: a.y + ((b.y - a.y) * offset) / length });
      offset += spacing;
    }

    carried = length - (offset - spacing);
  }

  result.push(points.at(-1)!);
  return result;
}
