import { describe, expect, it, vi } from 'vitest';
import { defaultBrush } from '../brush';
import { ribbonBrush } from '../composition/ribbonBrushEngine';
import { createRibbonSampler } from '../composition/ribbonGeometry';
import { createBrushSolverRegistry } from './brushSolver';
import { ribbonBounds } from './solvers/ribbonBrushSolver';

it('creates one solver per requested ID, accounts for live allocations and releases each once', () => {
  const make = () => ({ prepare: vi.fn(), bytes: () => 72, destroy: vi.fn() });
  const ink = vi.fn(make),
    dry = vi.fn(make);
  const registry = createBrushSolverRegistry({ ink, dry }, (make) => make());
  expect(registry.bytes()).toBe(0);
  expect(() => registry.get('constructor')).toThrow('not registered');
  const solver = registry.get('ink');
  expect(registry.get('ink')).toBe(solver);
  expect(ink).toHaveBeenCalledOnce();
  expect(dry).not.toHaveBeenCalled();
  expect(registry.bytes()).toBe(72);
  registry.destroy();
  registry.destroy();
  expect(solver.destroy).toHaveBeenCalledOnce();
  expect(registry.bytes()).toBe(0);
});

describe('fixed-angle ribbon', () => {
  const brush = { ...defaultBrush(), size: 40 };
  const nib = { nibAngle: 0, nibAspect: 0.2 };
  const point = (x: number, y: number, pressure = 1) => ({ x, y, pressure, time: 0 });

  it('sweeps a narrower line parallel to the nib and scales with pressure', () => {
    const run = (x: number, y: number, pressure: number) =>
      createRibbonSampler(brush, nib).add([point(80, 80, pressure), point(x, y, pressure)])[1]!;
    expect(ribbonBounds([run(160, 80, 1)], 0, 0)?.height).toBe(10);
    expect(ribbonBounds([run(80, 160, 1)], 0, 0)?.width).toBe(42);
    expect(ribbonBounds([run(80, 160, 0.5)], 0, 0)?.width).toBe(22);
    const rotated = createRibbonSampler(brush, { ...nib, nibAngle: 90 }).add([point(80, 80), point(160, 80)]);
    expect(ribbonBounds(rotated, 0, 0)?.height).toBe(42);
  });

  it('bounds signed tiles and emits identical segments across batches and discarded predictions', () => {
    const points = [point(-8, 40), point(132, 60, 0.7), point(285, 70)];
    const sampler = createRibbonSampler(brush, nib);
    const first = sampler.add([points[0]!]);
    sampler.preview([point(-500, -400)]);
    const segments = [...first, ...sampler.add(points.slice(1))];
    expect(segments).toEqual(createRibbonSampler(brush, nib).add(points));
    expect(segments[2]!.tiles()).toEqual(['0,0', '1,0']);
    expect(ribbonBounds(segments, -1, 0)?.x).toBe(227);
    expect(ribbonBounds(segments, 4, 0)).toBeUndefined();
    expect(ribbonBounds(segments, 1, 0)?.x).toBe(0);
  });

  it('paints the current footprint when pressure changes without motion', () => {
    const sampler = createRibbonSampler(brush, nib);
    sampler.add([point(50, 50, 0.1)]);
    const [press] = sampler.add([point(50, 50, 1)]);
    expect(press!.start.radius).toBe(20);
    expect(press!.end.radius).toBe(20);
  });

  it('rejects degenerate nib settings at selection', () => {
    expect(() => ribbonBrush.select({ nibAngle: 181, nibAspect: 1 })).toThrow();
    expect(() => ribbonBrush.select({ nibAngle: NaN, nibAspect: 0.4 })).toThrow();
    expect(() => ribbonBrush.select({ nibAngle: 20, nibAspect: 0 })).toThrow();
  });
});
