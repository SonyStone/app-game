import { TILE_SIZE } from '../../brush';
import type { BrushMark } from '../brushSolver';

/** A copyable swept ellipse in document coordinates, with unit nib direction and minor/major aspect ratio. */
export type RibbonSegment = BrushMark & {
  start: BrushMark;
  end: BrushMark;
  nib: { cos: number; sin: number; aspect: number };
};

/** Verifies geometry before grouping marks, allocating tiles or encoding GPU commands. */
export function ribbonSegment(mark: BrushMark): RibbonSegment {
  if (!isSegment(mark)) {
    throw new Error('The ribbon solver requires swept nib segments.');
  }

  return mark;
}

/** Document-space bounds include the shader's half-pixel ramp in nib coordinates. */
export function segmentBounds({ start, end, nib }: RibbonSegment) {
  const rx = Math.hypot(nib.cos, nib.aspect * nib.sin);
  const ry = Math.hypot(nib.sin, nib.aspect * nib.cos);
  const pad = Math.ceil(0.5 / nib.aspect);
  return {
    left: Math.floor(Math.min(start.x - rx * start.radius, end.x - rx * end.radius) - pad),
    right: Math.ceil(Math.max(start.x + rx * start.radius, end.x + rx * end.radius) + pad),
    top: Math.floor(Math.min(start.y - ry * start.radius, end.y - ry * end.radius) - pad),
    bottom: Math.ceil(Math.max(start.y + ry * start.radius, end.y + ry * end.radius) + pad)
  };
}

/** Visits only the columns crossed in each tile row, including the antialias fringe. */
export function ribbonTiles(mark: BrushMark) {
  const segment = ribbonSegment(mark);
  const { start, end, nib } = segment;
  const bounds = segmentBounds(segment);
  const pad = Math.ceil(0.5 / nib.aspect);
  const keys: string[] = [];
  const radius = Math.max(start.radius, end.radius);
  const rx = radius * Math.hypot(nib.cos, nib.aspect * nib.sin) + pad;
  const ry = radius * Math.hypot(nib.sin, nib.aspect * nib.cos) + pad;
  const dx = end.x - start.x,
    dy = end.y - start.y;
  for (let y = Math.floor(bounds.top / TILE_SIZE); y < Math.ceil(bounds.bottom / TILE_SIZE); y++) {
    const a = dy ? (y * TILE_SIZE - ry - start.y) / dy : 0;
    const b = dy ? ((y + 1) * TILE_SIZE + ry - start.y) / dy : 1;
    const x0 = start.x + Math.max(0, Math.min(a, b)) * dx;
    const x1 = start.x + Math.min(1, Math.max(a, b)) * dx;
    const left = Math.max(bounds.left, Math.floor(Math.min(x0, x1) - rx));
    const right = Math.min(bounds.right, Math.ceil(Math.max(x0, x1) + rx));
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
