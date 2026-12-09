import { abrCoveragePlan } from '@app-game/abr-paint/gpu/coverage';
import type { TgpuRoot } from 'typegpu';
import { expect, it, vi } from 'vitest';
import { defaultBrush } from '../../brush';
import { roundAbrSelection } from '../../composition/resolveRoundBrush';
import { createDocument } from '../../document';
import { createBrushSolverHost } from '../brushSolverHost';
import { createStrokeRaster } from '../strokeRaster';
import { createStrokeData, createStrokeState } from '../strokeState';
import type { StrokeScratch } from '../tileTextures';
import { createAbrBrushSolver } from './abrBrushSolver';

const coverage = vi.hoisted(() => ({ clear: vi.fn(), restore: vi.fn() }));
vi.mock('@app-game/abr-paint/gpu/abrStamps', () => ({
  createAbrStamps: () => ({
    prepare() {},
    beginPaint() {},
    endPaint() {},
    draw() {},
    composite() {},
    rasterScale: () => 1,
    coveragePlan: () => abrCoveragePlan({ mask: true, dual: false, scale: 1, transient: false }),
    createTile: () => ({ coverage })
  })
}));

it('submits an ordinary two-tile deposit once when evicting cached display textures', async () => {
  const host = fixture();
  host.state.begin(host.layer, () => host.solver.prepare(host.layer, host.brush, host.settings));
  await host.stroke.current!.solver.paint!([{ x: 256, y: 20, radius: 12, flow: 1 }]);

  expect(host.remove).toHaveBeenCalledTimes(2);
  expect(host.submit).toHaveBeenCalledOnce();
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
function fixture() {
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
    residency: { configure, ensure: async () => ({ scratch }) },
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
    onPaintProgress: undefined,
    comparisons: {}
  });
  const solver = createAbrBrushSolver(root, { ...host, capture: vi.fn() });
  const layer = createDocument().active;
  const brush = defaultBrush();
  const settings = { values: roundAbrSelection(brush).settings.values, size: brush.size, mixing: brush.mixing };
  return { configure, submit, remove, stroke, solver, settings, layer, brush, scratch, state };
}
