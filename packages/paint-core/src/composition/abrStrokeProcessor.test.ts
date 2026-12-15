import { prepareAbrBrush } from '@app-game/abr-paint/preset';
import { describe, expect, it } from 'vitest';
import { defaultBrush, type Sample } from '../brush';
import { createAbrProcessor } from './abrStrokeProcessor';

function abrBrush(smoothingAmount: number, useSmoothing = true) {
  const prepared = prepareAbrBrush({
    id: 'pencil',
    name: 'Animator Pencil',
    preset: { kind: 'brush', sourceId: 'fixture', tip: { kind: 'computed' } },
    resources: [],
    source: { format: 'photoshop-abr/v1', bytes: new Uint8Array() }
  });
  const values = prepared.engine.settings.values;
  return {
    ...defaultBrush(),
    size: 7,
    engine: {
      id: 'abr',
      settings: {
        ...prepared.engine.settings,
        values: {
          ...values,
          useSmoothing,
          smoothing: { ...values.smoothing, amount: smoothingAmount }
        }
      }
    }
  };
}

/** Sparse ~90 px arc samples like a fast flick at ~100 Hz. */
const sparseArc: Sample[] = [
  { x: 100, y: 100, pressure: 0.4, time: 0 },
  { x: 180, y: 120, pressure: 0.5, time: 10 },
  { x: 250, y: 180, pressure: 0.5, time: 20 },
  { x: 280, y: 270, pressure: 0.5, time: 30 },
  { x: 260, y: 360, pressure: 0.4, time: 40 }
];

describe('createAbrProcessor curve fitting', () => {
  it('subdivides sparse fast arc points into smooth curves when ABR smoothing is 0', () => {
    const processor = createAbrProcessor(abrBrush(0, true), 1);
    const points = [...processor.add(sparseArc), ...processor.finish()];
    // Raw passthrough would emit only 5 vertices; midpoint quadratic subdivision produces dense curve steps.
    expect(points.length).toBeGreaterThan(sparseArc.length * 4);
    expect(points[0]).toMatchObject({ x: 100, y: 100 });
    expect(points.at(-1)).toMatchObject({ x: 260, y: 360 });
    expect(processor.canSplitContact).toBe(true);
  });

  it('also curves sparse fast arc points when Photoshop leash smoothing is active', () => {
    const processor = createAbrProcessor(abrBrush(40, true), 1);
    const points = [...processor.add(sparseArc), ...processor.finish()];
    expect(points.length).toBeGreaterThan(sparseArc.length * 3);
    expect(processor.predict).toBeUndefined();
    expect(processor.canSplitContact).toBe(false);
  });
});
