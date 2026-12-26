import { syntheticPath } from '@app-game/abr-brush/stroke';
import type { AbrBrushSettings } from '@app-game/abr-paint/engine';
import { prepareAbrBrush } from '@app-game/abr-paint/preset';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultBrush } from '../brush';
import type { PaintRenderer } from '../composition/contracts';
import { studioBrushRecipe } from '../composition/studioBrushRecipe';
import { applyPressureCurve } from '../pressureCurve';
import { preparePreview, previewBrushSize, rubsPaint } from './prepare';
import { createPreviewRuntime, samplePath } from './runtime';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('opens an ABR stabilizer preview with Paint’s stabilizer processor', async () => {
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      transferToImageBitmap() {
        return {};
      }
    }
  );
  const brush = defaultBrush();
  const preset = prepareAbrBrush({
    id: 'preview',
    name: 'Preview',
    preset: { kind: 'brush', sourceId: 'fixture', tip: { kind: 'computed' } },
    resources: [],
    source: { format: 'abr-codec/v1', bytes: new Uint8Array() }
  });
  brush.engine = preset.engine;
  brush.stroke.mode = 'stabilizer';
  const stabilize = vi.spyOn(studioBrushRecipe.processors, 'stabilizer');
  const renderer = {
    begin() {},
    preview() {},
    cancel() {},
    restoreTools() {},
    setLinearBlending() {},
    clipStroke() {},
    render() {},
    releaseLayer() {},
    destroy() {}
  } as unknown as PaintRenderer;
  const preview = createPreviewRuntime(async () => renderer);
  try {
    const reply = await preview.run({
      action: 'begin',
      id: 1,
      revision: 1,
      target: 1,
      points: [],
      configuration: {
        kind: 'brush',
        brush,
        resources: preset.resources,
        width: 8,
        height: 8,
        dpr: 1,
        background: '#ffffff'
      }
    });
    expect(reply.type).toBe('image');
    expect(stabilize).toHaveBeenCalledWith(brush, 1);
  } finally {
    preview.dispose();
  }
});

it.each(['eraser', 'clear'] as const)(
  'erases from a wash over a checkerboard, so the erased shape shows on white paper (%s)',
  async (kind) => {
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        transferToImageBitmap() {
          return {};
        }
      }
    );
    const brush = defaultBrush();
    const preset = prepareAbrBrush({
      id: 'preview',
      name: 'Preview',
      preset: { kind: 'brush', sourceId: 'fixture', tip: { kind: 'computed' } },
      resources: [],
      source: { format: 'abr-codec/v1', bytes: new Uint8Array() }
    });
    if (kind === 'eraser') {
      brush.tool = 'eraser';
    } else {
      // The eraser's version of a brush it erases with: the same ABR brush in the Clear mode.
      brush.engine = { ...preset.engine, settings: { ...(preset.engine.settings as object), blendMode: 'Cler' } };
    }
    const render = vi.fn();
    const renderer = {
      begin() {},
      preview() {},
      cancel() {},
      restoreTools() {},
      setLinearBlending() {},
      clipStroke() {},
      render,
      releaseLayer() {},
      destroy() {}
    } as unknown as PaintRenderer;
    const preview = createPreviewRuntime(async () => renderer);
    try {
      const reply = await preview.run({
        action: 'begin',
        id: 1,
        revision: 1,
        target: 1,
        points: [],
        configuration: {
          kind: 'brush',
          brush,
          resources: kind === 'clear' ? preset.resources : [],
          width: 8,
          height: 8,
          dpr: 1,
          background: '#ffffff'
        }
      });
      expect(reply.type === 'error' ? reply.message : reply.type).toBe('image');
      const layers = render.mock.calls[0]![0] as { name: string; tiles: Map<string, Uint8Array> }[];
      expect(layers.map((layer) => layer.name)).toEqual(['checker', 'paint']);
      const wash = layers[1]!.tiles.get('0,0')!;
      // A mid-tone, well apart from the white paper and the light checks.
      expect(wash[0]).toBeLessThan(200);
      expect(wash[3]).toBe(255);
    } finally {
      preview.dispose();
    }
  }
);

it.each(['SmTl', 'MixB', 'ShTl', 'BlTl'])('gives a %s brush of the library paint to work on', async (type) => {
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      transferToImageBitmap() {
        return {};
      }
    }
  );
  const brush = defaultBrush();
  const preset = prepareAbrBrush({
    id: 'preview',
    name: 'Preview',
    preset: { kind: 'brush', sourceId: 'fixture', tip: { kind: 'computed' } },
    resources: [],
    source: { format: 'abr-codec/v1', bytes: new Uint8Array() }
  });
  const settings = preset.engine.settings as AbrBrushSettings;
  brush.engine = {
    ...preset.engine,
    settings: { ...settings, values: { ...settings.values, tool: { ...settings.values.tool, type } } }
  };
  const render = vi.fn();
  const renderer = new Proxy({ render } as unknown as PaintRenderer, {
    get: (target, key) => (key === 'then' ? undefined : (Reflect.get(target, key) ?? (() => {})))
  });
  const preview = createPreviewRuntime(async () => renderer);
  try {
    // A width of 7.4 document pixels: the layers must reach past the last pixel, or the ground shows through it.
    const reply = await preview.run({
      action: 'begin', id: 1, revision: 1, target: 1, points: [],
      configuration: { kind: 'brush', brush, resources: preset.resources, width: 13, height: 14, dpr: 1.75, background: '#333333' }
    });
    expect(reply.type === 'error' ? reply.message : reply.type).toBe('image');
    const layers = render.mock.calls[0]![0] as { name: string; tiles: Map<string, Uint8Array> }[];
    expect(layers.map(({ name }) => name)).toEqual(['background', 'paint']);
    expect(layers[0]!.tiles.get('0,0')![8 * 4 + 3]).toBe(255);

  } finally {
    preview.dispose();
  }
});

it('maps the sample path through the pen pressure curve', () => {
  const curve = {
    points: [
      { x: 0, y: 0 },
      { x: 0.5, y: 0.1 },
      { x: 1, y: 1 }
    ]
  };
  const raw = syntheticPath();
  const mapped = samplePath({ pressureCurve: curve });
  expect(mapped.map((point) => point.pressure)).toEqual(raw.map((point) => applyPressureCurve(curve, point.pressure)));
  expect(mapped.some((point, index) => point.pressure !== raw[index]!.pressure)).toBe(true);
  expect(samplePath({})).toEqual(raw);
});

it('builds distinct sample paths for dab and short variants', () => {
  const dab = samplePath({ variant: 'dab' });
  expect(dab).toHaveLength(1);
  expect(dab[0]).toMatchObject({ x: 0.5, y: 0.5, pressure: 1 });

  const short = samplePath({ variant: 'short' });
  expect(short.length).toBeGreaterThan(10);
  expect(short.length).toBeLessThan(syntheticPath().length);
  expect(short[0]!.x).toBeCloseTo(0.18);
  expect(short.at(-1)!.x).toBeCloseTo(0.82);
  expect(short[Math.floor(short.length / 2)]!.pressure).toBeCloseTo(1);
});

it('fits sample brush sizes inside compact dab and short previews while preserving interactive size', () => {
  const big = { ...defaultBrush(), size: 90 };
  const dab = preparePreview(
    { kind: 'brush', brush: big, width: 76, height: 76, dpr: 2, background: '#ffffff', variant: 'dab' },
    false
  );
  expect(dab.brush.size).toBe(previewBrushSize(big, 38, 'dab', 38));
  expect(dab.brush.size).toBeGreaterThan(16);
  expect(dab.brush.size).toBeLessThanOrEqual(38 * 0.74);

  const short = preparePreview(
    { kind: 'brush', brush: big, width: 156, height: 76, dpr: 2, background: '#ffffff', variant: 'short' },
    false
  );
  expect(short.brush.size).toBe(previewBrushSize(big, 38, 'short', 78));
  expect(short.brush.size).toBeLessThanOrEqual(38 * 0.7);

  const interactive = preparePreview(
    { kind: 'brush', brush: big, width: 76, height: 76, dpr: 2, background: '#ffffff', variant: 'dab' },
    true
  );
  expect(interactive.brush.size).toBe(90);

  // Low-flow airbrushes stay visible on a single dab while remaining lighter than opaque brushes.
  const airbrush = { ...defaultBrush(), size: 88, hardness: 0, flow: 0.12, spacing: 0.08 };
  const airDab = preparePreview(
    { kind: 'brush', brush: airbrush, width: 76, height: 76, dpr: 2, background: '#ffffff', variant: 'dab' },
    false
  );
  expect(airDab.brush.flow).toBeGreaterThan(0.3);
  expect(airDab.brush.flow).toBeLessThan(0.6);
});

it('rubs a sample of a brush without paint of its own, at a size its scattering does not shrink', () => {
  const brush = (type: string, load = 100) => {
    const preset = prepareAbrBrush({
      id: 'preview',
      name: 'Preview',
      preset: { kind: 'brush', sourceId: 'fixture', tip: { kind: 'computed' } },
      resources: [],
      source: { format: 'abr-codec/v1', bytes: new Uint8Array() }
    });
    const settings = preset.engine.settings as AbrBrushSettings;
    const values = {
      ...settings.values,
      useScattering: true,
      scattering: { ...settings.values.scattering, scatter: 400 },
      tool: { ...settings.values.tool, type, load }
    };
    return { ...defaultBrush(), size: 175, engine: { ...preset.engine, settings: { ...settings, values } } };
  };
  expect(['SmTl', 'BlTl', 'ShTl', 'MixB', 'PbTl'].map((type) => rubsPaint(brush(type)))).toEqual([true, true, true, false, false]);
  expect(rubsPaint(brush('MixB', 3))).toBe(true);
  expect(rubsPaint(defaultBrush())).toBe(false);

  const size = (type: string) =>
    preparePreview({ kind: 'brush', brush: brush(type), width: 360, height: 88, dpr: 2, background: '#333333' }, false).brush.size;
  expect(size('SmTl')).toBe(24);
  expect(size('PbTl')).toBeLessThan(12);
});
