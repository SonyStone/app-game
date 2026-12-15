import { describe, expect, it } from 'vitest';
import { dabStroke, samplePaper } from './paper';

describe('paper deposits', () => {
  it('carries spacing across input batches along the same polyline', () => {
    const sparse = dabStroke(
      [
        { x: 0, y: 0 },
        { x: 120, y: 0 }
      ],
      20
    );
    const dense = dabStroke(
      Array.from({ length: 121 }, (_, x) => ({ x, y: 0 })),
      20
    );
    expect(dense.length).toBe(sparse.length);
    dense.forEach((dab, i) => expect(dab.x).toBeCloseTo(sparse[i]!.x));
  });

  it('makes light pressure smaller and less opaque', () => {
    const [light] = dabStroke([{ x: 0, y: 0, pressure: 0.25 }], 40, [0, 0, 0], 0.8);
    expect(light!.radius).toBe(5);
    expect(light!.opacity).toBe(0.2);
  });

  it('samples rotated thin tips and blends deposits in scene order', () => {
    const dabs = dabStroke([{ x: 20, y: 20 }], 20, [1, 0, 0], 1, Math.PI / 2, 0.2);
    const scene = { width: 40, height: 40, dabs };
    expect(samplePaper(scene, 20, 27)).toBe('#ff0000');
    expect(samplePaper(scene, 27, 20)).toBe('#faf6ed');
    const blue = dabStroke([{ x: 20, y: 20 }], 20, [0, 0, 1], 0.5);
    expect(samplePaper({ ...scene, dabs: [...dabs, ...blue] }, 20, 20)).toBe('#800080');
  });
});
