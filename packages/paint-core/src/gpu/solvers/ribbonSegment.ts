import { TILE_SIZE } from '../../brush';
import type { BrushMark } from '../brushSolver';

/** A copyable swept ellipse in document coordinates, with unit nib direction and minor/major aspect ratio. */
export type RibbonSegment = BrushMark & {
  start: BrushMark;
  end: BrushMark;
  nib: { cos: number; sin: number; aspect: number };
};

/** Rejects malformed batches before changing history or preview tiles. */
export function validateRibbonMarks(marks: readonly BrushMark[]) {
  if (!marks.every(isSegment)) {
    throw new Error('The ribbon solver requires swept nib segments.');
  }
}

/** Outward rounding includes every document pixel whose unit square overlaps the sweep. */
export function segmentBounds({ start, end, nib }: RibbonSegment) {
  const rx = Math.hypot(nib.cos, nib.aspect * nib.sin);
  const ry = Math.hypot(nib.sin, nib.aspect * nib.cos);
  return {
    left: Math.floor(Math.min(start.x - rx * start.radius, end.x - rx * end.radius)),
    right: Math.ceil(Math.max(start.x + rx * start.radius, end.x + rx * end.radius)),
    top: Math.floor(Math.min(start.y - ry * start.radius, end.y - ry * end.radius)),
    bottom: Math.ceil(Math.max(start.y + ry * start.radius, end.y + ry * end.radius))
  };
}

/** Finds the horizontal extent of the convex sweep inside each tile row.
 * Its boundary consists of two ellipse arcs and the two common outer tangents.
 */
export function ribbonTiles(segment: RibbonSegment) {
  const { start, end, nib } = segment;
  if (Math.max(start.flow, end.flow) <= 0 || Math.max(start.radius, end.radius) <= 0) {
    return [];
  }

  const bounds = segmentBounds(segment);
  const xx = nib.cos ** 2 + (nib.sin * nib.aspect) ** 2;
  const yy = nib.sin ** 2 + (nib.cos * nib.aspect) ** 2;
  const xy = nib.cos * nib.sin * (1 - nib.aspect ** 2);
  const rx = Math.sqrt(xx),
    ry = Math.sqrt(yy);
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const lx = dx * nib.cos + dy * nib.sin,
    ly = (-dx * nib.sin + dy * nib.cos) / nib.aspect;
  const length = Math.hypot(lx, ly);
  const dr = start.radius - end.radius;
  const tangents = [];
  if (Math.abs(dr) < length) {
    const slope = dr / length;
    const side = Math.sqrt(1 - slope * slope);
    for (const sign of [-1, 1]) {
      const nx = (lx * slope - sign * ly * side) / length;
      const ny = ((ly * slope + sign * lx * side) / length) * nib.aspect;
      const ux = nx * nib.cos - ny * nib.sin,
        uy = nx * nib.sin + ny * nib.cos;
      tangents.push({
        x0: start.x + start.radius * ux,
        y0: start.y + start.radius * uy,
        x1: end.x + end.radius * ux,
        y1: end.y + end.radius * uy
      });
    }
  }

  const keys: string[] = [];
  for (let y = Math.floor(bounds.top / TILE_SIZE); y < Math.ceil(bounds.bottom / TILE_SIZE); y++) {
    const top = y * TILE_SIZE,
      bottom = top + TILE_SIZE;
    let left = Infinity,
      right = -Infinity;
    for (const point of [start, end]) {
      const lo = Math.max(top - point.y, -ry * point.radius);
      const hi = Math.min(bottom - point.y, ry * point.radius);
      if (lo >= hi) {
        continue;
      }

      // The extreme x at this y is a chord endpoint. Clamp each ellipse's free extremum to the row.
      for (const sign of [-1, 1]) {
        const h = Math.max(lo, Math.min(hi, (sign * point.radius * xy) / rx));
        const half = (nib.aspect / yy) * Math.sqrt(Math.max(0, yy * point.radius ** 2 - h * h));
        const x = point.x + (h * xy) / yy + sign * half;
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }

    for (const { x0, y0, x1, y1 } of tangents) {
      if (Math.max(y0, y1) <= top || Math.min(y0, y1) >= bottom || y0 === y1) {
        continue;
      }

      for (const h of [top, bottom]) {
        const t = Math.max(0, Math.min(1, (h - y0) / (y1 - y0)));
        const x = x0 + (x1 - x0) * t;
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }

    for (let x = Math.floor(left / TILE_SIZE); x < Math.ceil(right / TILE_SIZE); x++) {
      keys.push(`${x},${y}`);
    }
  }

  return keys;
}

function isSegment(mark: BrushMark): mark is RibbonSegment {
  return (
    'start' in mark &&
    endpoint(mark.start) &&
    'end' in mark &&
    endpoint(mark.end) &&
    'nib' in mark &&
    validNib(mark.nib)
  );
}

function validNib(value: unknown): value is RibbonSegment['nib'] {
  return (
    typeof value === 'object' &&
    value !== null &&
    'cos' in value &&
    finite(value.cos) &&
    'sin' in value &&
    finite(value.sin) &&
    Math.abs(Math.hypot(value.cos, value.sin) - 1) < 1e-6 &&
    'aspect' in value &&
    finite(value.aspect) &&
    value.aspect >= 0.02 &&
    value.aspect <= 1
  );
}

function endpoint(value: unknown): value is BrushMark {
  return (
    typeof value === 'object' &&
    value !== null &&
    'x' in value &&
    finite(value.x) &&
    'y' in value &&
    finite(value.y) &&
    'radius' in value &&
    finite(value.radius) &&
    value.radius >= 0 &&
    'flow' in value &&
    finite(value.flow)
  );
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
