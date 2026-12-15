import { describe, expect, it } from 'vitest';
import { createViewportCamera } from './viewportCamera';

describe('viewport camera orientation', () => {
  it('projects Front with X right and Z up', () => {
    const { rows } = createViewportCamera({ direction: [0, -1, 0], up: [0, 0, 1] }, 260, 260);
    expect(rows[0][0]).toBeGreaterThan(0);
    expect(rows[1][2]).toBeGreaterThan(0);
    expect(rows[3][1]).toBe(1);
  });

  it('carries roll at the Top pole without falling back to world-up', () => {
    const { rows } = createViewportCamera({ direction: [0, 0, 1], up: [1, 0, 0] }, 260, 260);
    expect(rows.flat().every(Number.isFinite)).toBe(true);
    expect(rows[0][1]).toBeLessThan(0);
    expect(rows[1][0]).toBeGreaterThan(0);
    expect(rows[3][2]).toBe(-1);
  });

  it('corrects the horizontal projection for viewport aspect ratio', () => {
    const orientation = { direction: [0, -1, 0], up: [0, 0, 1] } as const;
    const square = createViewportCamera(orientation, 260, 260);
    const wide = createViewportCamera(orientation, 520, 260);
    expect(wide.rows[0][0]).toBeCloseTo(square.rows[0][0] / 2);
    expect(wide.rows[1]).toEqual(square.rows[1]);
  });
});
