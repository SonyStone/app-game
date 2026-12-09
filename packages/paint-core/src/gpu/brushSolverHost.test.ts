import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createBrushSolverHost } from './brushSolverHost';

it('lends solvers a frozen copy of the comparisons, so a solver cannot select a reference path', () => {
  const comparisons = { directSmudge: true };
  const host = createBrushSolverHost({ raster: {}, residency: {}, displayCache: {}, comparisons } as unknown as Parameters<typeof createBrushSolverHost>[0]);

  expect(host.comparisons).toEqual({ directSmudge: true });
  expect(Object.isFrozen(host.comparisons)).toBe(true);
  expect(() => {
    (host.comparisons as { directSmudge?: boolean }).directSmudge = false;
  }).toThrow(TypeError);
  expect(comparisons.directSmudge).toBe(true);
});

it('keeps renderer assembly out of every package export', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    exports: Record<string, string>;
  };

  expect(Object.values(manifest.exports)).not.toContain('./src/gpu/rendererAssembly.ts');
});
