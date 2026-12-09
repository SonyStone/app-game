import { TILE_SIZE, type Brush, type Sample } from '../brush';
import type { BrushMark } from '../gpu/brushSolver';

/** Sweeps an elliptical nib between successive pressure samples. Preview borrows the last real endpoint. */
export function createRibbonSampler(brush: Brush, settings: { nibAngle: number; nibAspect: number }) {
  const angle = (settings.nibAngle * Math.PI) / 180;
  const nib = { cos: Math.cos(angle), sin: Math.sin(angle), aspect: settings.nibAspect };
  let previous: BrushMark | undefined;
  return {
    add: (samples: readonly Sample[]) => segments(samples, true),
    preview: (samples: readonly Sample[]) => segments(samples, false)
  };

  function segments(samples: readonly Sample[], advance: boolean) {
    const marks: RibbonSegment[] = [];
    let from = previous;
    for (const sample of samples) {
      if (![sample.x, sample.y, sample.pressure, sample.time].every(Number.isFinite)) {
        continue;
      }

      const pressure = Math.max(0, Math.min(1, sample.pressure));
      const to = {
        x: sample.x,
        y: sample.y,
        radius: Math.max(0.25, brush.size * 0.5 * (brush.pressureSize ? pressure : 1)),
        flow: brush.flow * (brush.pressureFlow ? pressure : 1)
      };
      const start = from && (from.x !== to.x || from.y !== to.y) ? from : to;
      marks.push(new RibbonSegment(start, to, nib));
      from = to;
    }

    if (advance) {
      previous = from;
    }

    return marks;
  }
}

type Nib = { cos: number; sin: number; aspect: number };

/** Swept nib in document space. Culling uses the support radius of the ellipse on each axis. */
export class RibbonSegment implements BrushMark {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly flow: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;

  constructor(
    readonly start: BrushMark,
    readonly end: BrushMark,
    readonly nib: Nib
  ) {
    this.x = end.x;
    this.y = end.y;
    this.radius = end.radius;
    this.flow = end.flow;
    const rx = Math.hypot(nib.cos, nib.aspect * nib.sin);
    const ry = Math.hypot(nib.sin, nib.aspect * nib.cos);
    this.left = Math.floor(Math.min(start.x - rx * start.radius, end.x - rx * end.radius) - 1);
    this.right = Math.ceil(Math.max(start.x + rx * start.radius, end.x + rx * end.radius) + 1);
    this.top = Math.floor(Math.min(start.y - ry * start.radius, end.y - ry * end.radius) - 1);
    this.bottom = Math.ceil(Math.max(start.y + ry * start.radius, end.y + ry * end.radius) + 1);
  }

  /** Visits only the columns crossed in each tile row, including the antialias fringe. */
  tiles() {
    const keys: string[] = [];
    const { start, end, nib } = this;
    const radius = Math.max(start.radius, end.radius);
    const rx = radius * Math.hypot(nib.cos, nib.aspect * nib.sin) + 1;
    const ry = radius * Math.hypot(nib.sin, nib.aspect * nib.cos) + 1;
    const dx = end.x - start.x,
      dy = end.y - start.y;
    for (let y = Math.floor(this.top / TILE_SIZE); y < Math.ceil(this.bottom / TILE_SIZE); y++) {
      const a = dy ? (y * TILE_SIZE - ry - start.y) / dy : 0;
      const b = dy ? ((y + 1) * TILE_SIZE + ry - start.y) / dy : 1;
      const x0 = start.x + Math.max(0, Math.min(a, b)) * dx;
      const x1 = start.x + Math.min(1, Math.max(a, b)) * dx;
      const left = Math.max(this.left, Math.floor(Math.min(x0, x1) - rx));
      const right = Math.min(this.right, Math.ceil(Math.max(x0, x1) + rx));
      for (let x = Math.floor(left / TILE_SIZE); x < Math.ceil(right / TILE_SIZE); x++) {
        keys.push(`${x},${y}`);
      }
    }

    return keys;
  }
}
