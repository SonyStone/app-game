import { expect, it, vi } from 'vitest';
import { createDocument, TILE_BYTES, type Layer } from '../document';
import { mergeTilePixels } from '../layerMerge';
import { unpackTile } from '../tilePixels';
import { compositionSignature, createFrameComposer } from './frameComposer';
import { frameComposerPasses } from './frameComposerPasses';
import * as renderGraph from './renderGraph';
import { createTransientPool } from './renderGraph';
import { createStackMemory } from './stackMemory';
import { createStrokeData } from './strokeState';
import type { TargetView } from './targetView';
import { createViewDamage } from './viewDamage';

it('binds each declared frame pass condition to a composer predicate', () => {
  const createGraph = vi.spyOn(renderGraph, 'createRenderGraph');
  try {
    presentationFixture();
    const passes = createGraph.mock.calls[0]![1];
    for (const pass of frameComposerPasses) {
      if ('condition' in pass) {
        expect(passes.find(({ name }) => name === pass.name)?.when, pass.condition).toBeTypeOf('function');
      }
    }
  } finally {
    createGraph.mockRestore();
  }
});

it('notifies once per presenting target after submission and damage acknowledgement, including cached frames', async () => {
  const { composer, submit, onPresent } = presentationFixture();
  const first = testTarget();
  const second = testTarget();
  const camera = { x: 0, y: 0, zoom: 1, angle: 0, mirrored: false };
  const size = { width: 16, height: 16 };

  await composer.render(first.target, [], camera, size, 1, false);
  await composer.render(first.target, [], camera, size, 1, false);
  expect(first.getCurrentTexture).toHaveBeenCalledTimes(2);
  expect(second.getCurrentTexture).not.toHaveBeenCalled();
  expect(onPresent).toHaveBeenCalledTimes(2);
  expect(composer.stats().viewportUpdate.pixels).toBe(0);

  for (const index of [0, 1]) {
    expect(onPresent.mock.calls[index]?.[0]).toBe(first.target.canvas);
    const acknowledged = first.presented.mock.invocationCallOrder[index]!;
    expect(submit.mock.invocationCallOrder[index]).toBeLessThan(acknowledged);
    expect(acknowledged).toBeLessThan(onPresent.mock.invocationCallOrder[index]!);
  }

  first.target.hold = first.target.presented;
  first.debug.mockReturnValue([{ resident: false, fallback: true }]);
  first.target.damage.invalidate();
  await composer.render(first.target, [], camera, size, 1, false);
  expect(submit).toHaveBeenCalledTimes(3);
  expect(first.getCurrentTexture).toHaveBeenCalledTimes(2);
  expect(first.presented).toHaveBeenCalledTimes(2);
  expect(onPresent).toHaveBeenCalledTimes(2);

  await composer.render(second.target, [], camera, size, 1, false);
  expect(onPresent).toHaveBeenCalledTimes(3);
  expect(onPresent.mock.lastCall?.[0]).toBe(second.target.canvas);
});

it('resolves one plain layer without float scratch and clears it when the last tile disappears', async () => {
  const { composer, beginRenderPass } = presentationFixture();
  const { target } = testTarget();
  const camera = { x: 8, y: 8, zoom: 1, angle: 0, mirrored: false };
  const size = { width: 16, height: 16 };
  const layer = createDocument().active;
  const view = target.view!;
  const resolve = vi.spyOn(view, 'resolveOf');

  await composer.render(target, [layer], camera, size, 1, false);
  expect(view.compositionPool.size()).toBe(0);
  expect(resolve).toHaveBeenCalledWith(view.entries.layer);
  expect(beginRenderPass).toHaveBeenCalledWith({
    colorAttachments: [{ view: view.entries.layer.render, loadOp: 'clear', storeOp: 'store' }]
  });

  for (const layers of [[{ ...layer, opacity: 0.5 }], [{ ...layer, visible: false }], [layer, createDocument().active]]) {
    await composer.render(target, layers, camera, size, 1, false);
    expect(resolve.mock.lastCall![0]).not.toBe(view.entries.layer);
  }
});

it('reports CPU timings and prunes clean composition when the device lacks timestamps', async () => {
  const { composer, createQuerySet } = presentationFixture();
  const { target } = testTarget();
  const camera = { x: 0, y: 0, zoom: 1, angle: 0, mirrored: false };
  const size = { width: 16, height: 16 };
  const onSample = vi.fn();
  await composer.render(target, [], camera, size, 1, false);
  expect(composer.stats().passTimings).toBeUndefined();

  composer.setPassTiming({ target: () => target.canvas, onSample });
  await composer.render(target, [], camera, size, 1, false);
  expect(composer.stats().passTimings).toEqual([
    { pass: 'present-viewport', gpuMs: null, cpuMs: expect.any(Number) },
    { pass: 'schedule-present-callback', gpuMs: null, cpuMs: expect.any(Number) }
  ]);
  expect(onSample).toHaveBeenCalledOnce();

  target.damage.invalidate();
  await composer.render(target, [], camera, size, 1, false);
  expect(composer.stats().passTimings?.map(({ pass }) => pass)).toEqual([
    'clear-composition', 'compose-layers', 'resolve-viewport', 'present-viewport', 'schedule-present-callback'
  ]);
  expect(createQuerySet).not.toHaveBeenCalled();

  composer.setPassTiming();
  await composer.render(target, [], camera, size, 1, false);
  expect(composer.stats().passTimings).toBeUndefined();
  expect(onSample).toHaveBeenCalledTimes(2);
});

it('uploads one prepared page after submission on every over-budget frame', async () => {
  let now = 0;
  let pending = 3;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const endFrame = vi.fn();
  const uploadRefinements = vi.fn((limit: number) => {
    const uploaded = Math.min(pending, limit);
    pending -= uploaded;
    return uploaded;
  });
  const virtual = {
    beginFrame: () => endFrame,
    streams: () => true,
    uploadedBytes: () => 0,
    hasRefinements() {
      now += 20;
      return pending > 0;
    },
    uploadRefinements
  } as unknown as Parameters<typeof createFrameComposer>[2]['virtual'];
  const { composer, submit, onPresent } = presentationFixture(virtual);
  const { target } = testTarget();
  const camera = { x: 0, y: 0, zoom: 1, angle: 0, mirrored: false };
  const size = { width: 16, height: 16 };

  try {
    composer.setPassTiming({ target: () => target.canvas, onSample: () => {} });
    for (const index of [0, 1, 2]) {
      await composer.render(target, [], camera, size, 1, false);
      expect(pending).toBe(2 - index);
      expect(uploadRefinements).toHaveBeenNthCalledWith(index + 1, 1);
      expect(endFrame).toHaveBeenNthCalledWith(index + 1, 0);
      expect(submit.mock.invocationCallOrder[index]!).toBeLessThan(uploadRefinements.mock.invocationCallOrder[index]!);
      expect(uploadRefinements.mock.invocationCallOrder[index]!).toBeLessThan(onPresent.mock.invocationCallOrder[index]!);
    }

    expect(composer.stats().passTimings?.map(({ pass }) => pass)).toEqual([
      'present-viewport', 'upload-virtual-pages', 'schedule-present-callback'
    ]);
  } finally {
    clock.mockRestore();
  }
});

/**
 * A drawing of `Base` (opaque red), a folder holding `Ink` (half-transparent blue, Multiply) and `Shade` (green,
 * clipped to Ink), then `Top` (white at half opacity), and the same layers flat.
 */
function drawings() {
  const grouped = createDocument();
  const base = grouped.activeId;
  paint(grouped, base, [255, 0, 0, 255]);
  grouped.changeLayer({ type: 'add-group' });
  const folder = grouped.activeId;
  grouped.changeLayer({ type: 'add', place: { parentId: folder, side: 'above' } });
  const ink = grouped.activeId;
  grouped.changeLayer({ type: 'update', id: ink, patch: { blend: 'multiply' } });
  paint(grouped, ink, [0, 0, 128, 128]);
  grouped.changeLayer({ type: 'add', place: { parentId: folder, anchorId: ink, side: 'above' } });
  const shade = grouped.activeId;
  grouped.changeLayer({ type: 'update', id: shade, patch: { clipping: true } });
  paint(grouped, shade, [0, 255, 0, 255]);
  grouped.changeLayer({ type: 'add' });
  const top = grouped.activeId;
  grouped.changeLayer({ type: 'update', id: top, patch: { opacity: 0.5 } });
  paint(grouped, top, [255, 255, 255, 255]);

  const flat = createDocument();
  flat.replace(
    grouped.nodes.flatMap((node) =>
      node.kind === 'group' ? [] : [{ ...node, parentId: undefined, tiles: new Map(node.tiles) }]
    ),
    top
  );
  return { grouped, flat, ids: { base, folder, ink, shade, top } };
}

function paint(doc: ReturnType<typeof createDocument>, layerId: string, [r, g, b, a]: number[]) {
  const pixels = new Uint8Array(TILE_BYTES);
  for (let index = 0; index < TILE_BYTES; index += 4) pixels.set([r!, g!, b!, a!], index);
  doc.commit([{ layerId, key: '0,0', before: undefined, after: pixels }]);
}

/** Composites tile `0,0` of `layers` bottom to top on the CPU, with the frame composer's clipping-base rule. */
function composite(layers: readonly Layer[], linear: boolean) {
  let result: Uint8Array | undefined;
  let base: 'none' | 'hidden' | Uint8Array | undefined = 'none';
  for (const layer of layers) {
    const clipped = !!layer.clipping && base !== 'none';
    if (clipped && base === 'hidden') continue;
    if (!layer.visible || layer.opacity <= 0) {
      if (!clipped) base = 'hidden';
      continue;
    }

    const pixels = unpackTile(layer.tiles.get('0,0') as Uint8Array);
    if (!clipped) base = pixels;
    result = mergeTilePixels(
      result,
      pixels,
      layer.blend,
      layer.opacity,
      clipped ? { base: base as Uint8Array } : undefined,
      linear
    );
  }

  return result;
}

it('composites layers in visible folders exactly as the same layers flat', () => {
  const { grouped, flat } = drawings();
  expect(compositionSignature(grouped.layers)).toBe(compositionSignature(flat.layers));
  for (const linear of [false, true]) {
    expect(sameBytes(composite(grouped.layers, linear), composite(flat.layers, linear))).toBe(true);
  }
});

it('changes the composition when a folder is hidden, as hiding its layers does', () => {
  const { grouped, flat, ids } = drawings();
  const shown = compositionSignature(grouped.layers);
  grouped.changeLayer({ type: 'update', id: ids.folder, patch: { visible: false } });
  flat.changeLayer({ type: 'update', id: ids.ink, patch: { visible: false } });
  flat.changeLayer({ type: 'update', id: ids.shade, patch: { visible: false } });
  expect(compositionSignature(grouped.layers)).not.toBe(shown);
  expect(compositionSignature(grouped.layers)).toBe(compositionSignature(flat.layers));
  expect(sameBytes(composite(grouped.layers, true), composite(flat.layers, true))).toBe(true);
});

it('clips a layer right above a folder to the folder, which the composition signature tells apart', () => {
  const { grouped, flat, ids } = drawings();
  grouped.changeLayer({ type: 'update', id: ids.top, patch: { clipping: true } });
  flat.changeLayer({ type: 'update', id: ids.top, patch: { clipping: true } });
  expect(grouped.layers.at(-1)).toMatchObject({ clipping: true, clipGroup: { id: ids.folder, base: true } });
  // Flat, Top would clip to Shade alone; clipped to the folder, it shows through Ink and Shade.
  expect(compositionSignature(grouped.layers)).not.toBe(compositionSignature(flat.layers));
});

it('tells a folder’s blend mode, opacity and nesting apart in the composition signature', () => {
  const { grouped, ids } = drawings();
  const signatures = new Set([compositionSignature(grouped.layers)]);
  grouped.changeLayer({ type: 'update', id: ids.folder, patch: { opacity: 0.5 } });
  signatures.add(compositionSignature(grouped.layers));
  grouped.changeLayer({ type: 'update', id: ids.folder, patch: { blend: 'normal' } });
  signatures.add(compositionSignature(grouped.layers));
  grouped.changeLayer({ type: 'update', id: ids.folder, patch: { opacity: 1 } });
  signatures.add(compositionSignature(grouped.layers));
  grouped.changeLayer({ type: 'group', ids: [ids.folder] });
  grouped.changeLayer({ type: 'update', id: grouped.activeId, patch: { blend: 'screen' } });
  signatures.add(compositionSignature(grouped.layers));
  expect(signatures.size).toBe(5);
});

/** Whether two composited tiles hold the same bytes; a deep `toEqual` would walk them an element at a time. */
function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined) {
  return !!a && !!b && Buffer.compare(a, b) === 0;
}

/** Runs the real composer and command batch with inert pipelines and an observable queue. */
function presentationFixture(virtual?: Parameters<typeof createFrameComposer>[2]['virtual']) {
  const pass = { end: () => {}, setScissorRect: () => {} };
  const submit = vi.fn();
  const beginRenderPass = vi.fn(() => pass);
  const createQuerySet = vi.fn();
  const root = {
    device: {
      features: new Set<GPUFeatureName>(),
      createQuerySet,
      queue: { submit },
      limits: { maxTextureDimension2D: 8192 },
      createCommandEncoder: () => ({ beginRenderPass, finish: () => ({}) })
    },
    createRenderPipeline: () => ({
      with: () => ({ with: () => ({ draw: () => {} }), draw: () => {} })
    })
  } as unknown as Parameters<typeof createFrameComposer>[0];
  // Empty layers exercise composition and presentation without allocating a tile or invoking the stroke rasterizer.
  const deps = {
    stroke: createStrokeData(),
    floating: { layerId: () => undefined },
    virtual,
    animateSelection: () => false,
    pixelGrid: () => false,
    linearBlending: () => false,
    overlay: () => undefined
  } as Parameters<typeof createFrameComposer>[2];
  const onPresent = vi.fn<(canvas: TargetView['canvas']) => void>();
  return { composer: createFrameComposer(root, 'bgra8unorm', deps, { onPresent }), submit, onPresent, createQuerySet, beginRenderPass };
}

function testTarget() {
  const damage = createViewDamage();
  const presented = vi.spyOn(damage, 'presented');
  const debug = vi.fn<() => { resident: boolean; fallback: boolean }[]>(() => []);
  const getCurrentTexture = vi.fn(() => ({ createView: () => ({}) }));
  const target = {
    canvas: { width: 16, height: 16 },
    context: { getCurrentTexture },
    view: {
      width: 16,
      height: 16,
      entries: { layer: { render: { label: 'layer' } } },
      compositionPool: createTransientPool(() => ({ render: {} }), () => {}),
      composedRender: {},
      resolveOf: () => ({}),
      present: {},
      dropBelow: () => {}
    },
    damage,
    memory: createStackMemory(),
    hold: '',
    presented: '',
    pages: () => ({ begin: () => {}, end: () => {}, debug }),
    selection: () => ({ render: () => {} })
  } as unknown as TargetView;
  return { target, presented, debug, getCurrentTexture };
}
