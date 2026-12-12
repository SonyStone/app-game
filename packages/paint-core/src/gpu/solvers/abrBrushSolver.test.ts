import { abrCoveragePlan } from '@app-game/abr-paint/gpu/coverage';
import type { TgpuRoot } from 'typegpu';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultBrush } from '../../brush';
import { roundAbrSelection } from '../../composition/resolveRoundBrush';
import { createDocument } from '../../document';
import { createBrushSolverHost } from '../brushSolverHost';
import { createStrokeRaster } from '../strokeRaster';
import { createStrokeData, createStrokeState } from '../strokeState';
import type { StrokeScratch } from '../tileTextures';
import { createAbrBrushSolver } from './abrBrushSolver';

const warmSampledBrush = vi.hoisted(() => vi.fn());
const rasterScale = vi.hoisted(() => vi.fn(() => 1));
afterEach(() => {
  warmSampledBrush.mockClear();
  rasterScale.mockReset();
});
const coverage = vi.hoisted(() => ({ clear: vi.fn(), restore: vi.fn() }));
vi.mock('@app-game/abr-paint/gpu/abrStamps', () => ({
  createAbrStamps: () => ({
    warmSampledBrush,
    prepare() {},
    beginPaint() {},
    endPaint() {},
    draw() {},
    composite() {},
    rasterScale,
    paintBatchSize: () => 512,
    coveragePlan: () => abrCoveragePlan({ mask: true, dual: false, scale: 1, transient: false }),
    createTile: () => ({ coverage })
  })
}));

it('warms sampled pipelines once before interactive contact without touching the document or submitting work', () => {
  fixture();
  expect(warmSampledBrush).not.toHaveBeenCalled();

  const host = fixture(async () => {});
  expect(warmSampledBrush).toHaveBeenCalledOnce();
  expect(host.submit).not.toHaveBeenCalled();
  expect(host.configure).not.toHaveBeenCalled();
  expect(host.stroke.current).toBeUndefined();

  host.solver.prepare(host.layer, host.brush, host.settings);
  host.solver.prepare(host.layer, host.brush, host.settings);
  expect(warmSampledBrush).toHaveBeenCalledOnce();
});

it('submits an ordinary two-tile deposit once when evicting cached display textures', async () => {
  const host = fixture();
  host.state.begin(host.layer, () => host.solver.prepare(host.layer, host.brush, host.settings));
  await host.stroke.current!.solver.paint!([{ x: 256, y: 20, radius: 12, flow: 1 }]);

  expect(host.remove).toHaveBeenCalledTimes(2);
  expect(host.submit).toHaveBeenCalledOnce();
});

it('bounds large coarse masks while leaving small tips in their raster batch', async () => {
  for (const size of [9, 222]) {
    rasterScale.mockReturnValue(4);
    const progress = vi.fn<(work?: number) => Promise<void>>().mockResolvedValue(undefined);
    const host = fixture(progress);
    host.state.begin(host.layer, () => host.solver.prepare(host.layer, host.brush, { ...host.settings, size }));
    const dabs = Array.from({ length: 145 }, () => ({ x: 128, y: 128, radius: size / 2, flow: 1 }));
    await host.stroke.current!.solver.paint!(dabs);
    await host.stroke.current!.solver.paint!(dabs);
    expect(progress.mock.calls.map(([work]) => work)).toEqual(size === 9 ? [145, 145] : [16, 64, 64, 1, 64, 64, 17]);
  }
});

it('fills a stamp buffer for fine tips but respects the raster batch when a single dab grows', async () => {
  const progress = vi.fn<(work?: number) => Promise<void>>().mockResolvedValue(undefined);
  const host = fixture(progress);
  host.state.begin(host.layer, () => host.solver.prepare(host.layer, host.brush, { ...host.settings, size: 9 }));
  const dabs = Array.from({ length: 1025 }, () => ({ x: 128, y: 128, radius: 4.5, flow: 1 }));
  await host.stroke.current!.solver.paint!(dabs);
  expect(progress.mock.calls.map(([work]) => work)).toEqual([1, 1]);

  progress.mockClear();
  dabs[1024]!.radius = 16;
  await host.stroke.current!.solver.paint!(dabs);
  expect(progress.mock.calls.map(([work]) => work)).toEqual([1, 1, 1]);
});

it('clears coverage when a restored tile has no saved channels and rejects partial readback', () => {
  const host = fixture();
  const solver = host.solver.prepare(host.layer, host.brush, host.settings);
  solver.restoreCoverage(host.scratch, []);
  expect(coverage.restore).toHaveBeenLastCalledWith(undefined, expect.any(Function), undefined);
  expect(() => solver.restoreCoverage(host.scratch, [new Uint8Array()])).toThrow('Incomplete ABR coverage');
});

it('starts retouch only after host initialization succeeds', () => {
  const host = fixture();
  const smudge = { strength: 1, fingerPainting: false, allLayers: false, layers: [host.layer] };
  const begin = () =>
    host.state.begin(host.layer, () => host.solver.prepare(host.layer, host.brush, { ...host.settings, smudge }));
  host.configure.mockImplementationOnce(() => {
    throw new Error('residency failed');
  });
  expect(begin).toThrow('residency failed');
  expect(host.solver.retouch.active).toBe(false);
  expect(host.stroke.current).toBeUndefined();
  begin();
  expect(host.solver.retouch.active).toBe(true);
});

/** Runs the real stroke host and command batch against recorded GPU submissions. */
function fixture(onPaintProgress?: (work?: number) => Promise<void>) {
  const submit = vi.fn();
  const root = {
    unwrap: (value: unknown) => value,
    device: {
      createCommandEncoder: () => ({
        copyTextureToTexture() {},
        beginRenderPass: () => ({ setScissorRect() {}, end() {} }),
        finish() {}
      }),
      queue: { submit }
    }
  } as unknown as TgpuRoot;
  const scratch = { resources: new Set() } as unknown as StrokeScratch;
  const configure = vi.fn();
  const remove = vi.fn((_id: string, beforeDestroy?: () => void) => beforeDestroy?.());
  const stroke = createStrokeData();
  const deps = {
    stroke,
    residency: { configure, useResident: () => undefined, ensure: async () => ({ scratch }) },
    displayCache: { remove },
    allowsTile: () => true,
    targets: { all: () => [], mark() {} },
    clip: { restore() {}, active: () => false }
  } as unknown as Parameters<typeof createStrokeRaster>[1];
  const state = createStrokeState(stroke, { ...deps, streaming: false, invalidateOverview() {} });
  const host = createBrushSolverHost({
    ...deps,
    raster: createStrokeRaster(root, deps),
    ensureMipmaps() {},
    paintBounds: undefined,
    linearBlending: () => false,
    onPaintProgress,
    comparisons: {}
  });
  const solver = createAbrBrushSolver(root, { ...host, capture: vi.fn() });
  const layer = createDocument().active;
  const brush = defaultBrush();
  const settings = { values: roundAbrSelection(brush).settings.values, size: brush.size, mixing: brush.mixing };
  return { configure, submit, remove, stroke, solver, settings, layer, brush, scratch, state };
}
