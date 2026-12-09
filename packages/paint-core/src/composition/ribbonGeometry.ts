import { type Brush, type Sample } from '../brush';
import type { BrushMark } from '../gpu/brushSolver';
import type { RibbonSegment } from '../gpu/solvers/ribbonSegment';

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
      marks.push({ ...to, start, end: to, nib });
      from = to;
    }

    if (advance) {
      previous = from;
    }

    return marks;
  }
}
