// @vitest-environment jsdom
import { createStrokeSampler, defaultBrush, type Brush } from '@app-game/paint-core/brush';
import 'fake-indexeddb/auto';
import { createEffect, createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createBrushLibrary,
  createBrushStorage,
  legacySampledId,
  presetErases,
  type BrushPreset
} from '../brush-library';
import { clearRoundBrush, createBrushTools } from './createBrushTools';

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
});

it.each(['brush', 'eraser', 'user'] as const)('draws identical %s dabs from the library document', async (kind) => {
  const { library, tools } = await setup();
  const legacy = defaultBrush();
  if (kind === 'user') {
    Object.assign(legacy, { size: 4, engine: { id: 'round', settings: { hardness: 0.2, spacing: 0.08 } } });
  }
  if (kind === 'eraser') {
    legacy.tool = 'eraser';
  }
  const preset =
    kind === 'user'
      ? library.add({ name: 'Fine', settings: legacy, resourceIds: [] })
      : library.find(kind === 'brush' ? 'builtin:soft-round' : 'builtin:eraser')!;
  expect(preset.nativeDocument).toBeDefined();
  tools.selectPreset(preset.id, 'brush');
  flush();
  const actual = tools.brush();
  expect(actual).toMatchObject(legacy);
  expect(actual.engine).toEqual(legacy.engine);

  const overrides = legacy.engine?.settings as object | undefined;
  const before = createStrokeSampler({ ...legacy, ...overrides });
  const after = createStrokeSampler({ ...actual, ...(actual.engine?.settings as object) });
  const samples = Array.from({ length: 6 }, (_, i) => ({ x: i * 4, y: i, pressure: 0.04 + i * 0.01, time: i * 9 }));
  expect(after.add(samples.slice(0, 2)).concat(after.add(samples.slice(2, 4)))).toEqual(
    before.add(samples.slice(0, 4))
  );
  expect(after.preview(samples.slice(4))).toEqual(before.preview(samples.slice(4)));
  expect(after.add(samples.slice(4))).toEqual(before.add(samples.slice(4)));
});

it('keeps separate brush and eraser settings while sharing colors', async () => {
  const { tools, library } = await setup();
  const ink = library.add(abrPreset());
  // Commands in one event, before any flush, must build on each other.
  tools.updateBrush({ size: 30, color: '#ff0000' });
  tools.selectPreset(ink.id, 'brush');
  flush();
  expect(tools.brush()).toMatchObject({ size: 2500, color: '#ff0000', engine: { id: 'abr' } });

  tools.chooseTool('eraser');
  flush();
  expect(tools.brush()).toMatchObject({ tool: 'eraser', color: '#ff0000' });
  expect(tools.brush().engine).toBeUndefined();
  expect(tools.brush().size).not.toBe(2500);
  tools.updateBrush({ size: 80 });
  tools.chooseTool('brush');
  flush();
  expect(tools.brush()).toMatchObject({ tool: 'brush', size: 2500, color: '#ff0000' });
  expect(tools.eraser()).toMatchObject({ tool: 'eraser', size: 80, color: '#ff0000' });

  // The lasso keeps painting settings of the last brush tool.
  tools.chooseTool('lasso');
  flush();
  expect(tools.tool()).toBe('lasso');
  expect(tools.slot()).toBe('brush');
  expect(tools.brush()).toMatchObject({ size: 2500, engine: { id: 'abr' } });
});

it('erases with the eraser’s own preset and size whatever the brush is', async () => {
  const clear = (brush: Brush) => (brush.engine?.id === 'mixer' ? undefined : clearRoundBrush(brush));
  const { tools, library } = await setup(undefined, clear);
  tools.updateBrush({ hardness: 0.9 });
  tools.chooseTool('eraser');
  tools.updateBrush({ size: 12, opacity: 0.5 });
  flush();
  expect(tools.preset()).toBe('builtin:eraser');
  expect(tools.brush()).toMatchObject({ tool: 'eraser', size: 12, opacity: 0.5 });
  expect(tools.brush().hardness).not.toBe(0.9);
  tools.chooseTool('brush');
  flush();
  expect(tools.brush()).toMatchObject({ tool: 'brush', size: defaultBrush().size, opacity: 1, hardness: 0.9 });

  // A painting preset chosen for the eraser erases with its shape; one that cannot erase becomes a round eraser.
  const pencil = library.add(roundPreset('Pencil', 6));
  tools.selectPreset(pencil.id, 'eraser');
  flush();
  expect(tools.brush()).toMatchObject({ tool: 'eraser', size: 6, hardness: 0.8 });
  const mixer = library.add({ name: 'Mixer', settings: { engine: { id: 'mixer', settings: {} } }, resourceIds: [] });
  tools.selectPreset(mixer.id, 'eraser');
  flush();
  expect(tools.brush().tool).toBe('eraser');
  expect(tools.brush().engine).toBeUndefined();
});

it('paints with the clear color as the brush it is, until a color is chosen', async () => {
  const clear = (brush: Brush) => (brush.engine?.id === 'mixer' ? undefined : clearRoundBrush(brush));
  const { tools, library } = await setup(undefined, clear);
  tools.updateBrush({ size: 40, hardness: 0.9, color: '#ff0000' });
  tools.setClear(true);
  flush();
  expect(tools.paintsClear()).toBe(true);
  expect(tools.tool()).toBe('brush');
  expect(tools.brush()).toMatchObject({ tool: 'eraser', size: 40, hardness: 0.9, color: '#ff0000' });
  // Settings change the brush, and a copy of it paints.
  tools.updateBrush({ size: 30 });
  const copy = tools.savePresetAs('Copy');
  flush();
  expect(copy.settings.tool).not.toBe('eraser');
  expect(tools.paintsClear()).toBe(true);

  // Another tool does not show the clear color, and the brush has it back.
  tools.chooseTool('lasso');
  flush();
  expect(tools.paintsClear()).toBe(false);
  tools.chooseTool('brush');
  flush();
  expect(tools.paintsClear()).toBe(true);

  tools.updateBrush({ color: '#ff0000' });
  flush();
  expect(tools.paintsClear()).toBe(false);
  expect(tools.brush()).toMatchObject({ tool: 'brush', size: 30, color: '#ff0000' });

  tools.setClear(true);
  tools.swapColors();
  flush();
  expect(tools.paintsClear()).toBe(false);

  // A brush that cannot erase goes on painting.
  const mixer = library.add({ name: 'Mixer', settings: { engine: { id: 'mixer', settings: {} } }, resourceIds: [] });
  tools.selectPreset(mixer.id, 'brush');
  tools.setClear(true);
  flush();
  expect(tools.canClear()).toBe(false);
  expect(tools.paintsClear()).toBe(false);
  expect(tools.brush().engine?.id).toBe('mixer');
});

it('swaps and resets colors, and limits sizes per engine', async () => {
  const { tools, library } = await setup();
  tools.updateBrush({ color: '#123456', backgroundColor: '#abcdef' });
  tools.swapColors();
  flush();
  expect(tools.brush()).toMatchObject({ color: '#abcdef', backgroundColor: '#123456' });
  tools.resetColors();
  tools.scaleSize(1000);
  flush();
  expect(tools.brush()).toMatchObject({ color: '#000000', backgroundColor: '#ffffff', size: 512 });

  tools.selectPreset(library.add({ ...abrPreset(), settings: { ...abrPreset().settings, size: 4000 } }).id, 'brush');
  tools.scaleSize(2);
  flush();
  expect(tools.brush().size).toBe(5000);
});

it('remembers changes per preset until they are reset or saved', async () => {
  const { tools, library } = await setup();
  const pencil = library.add(roundPreset('Pencil', 6));
  const marker = library.add(roundPreset('Marker', 60));
  tools.selectPreset(pencil.id, 'brush');
  tools.updateBrush({ size: 4, color: '#00ff00' });
  tools.selectPreset(marker.id, 'brush');
  flush();
  expect(tools.brush().size).toBe(60);
  tools.selectPreset(pencil.id, 'brush');
  flush();
  // Colors are not part of these presets, so they are not changes.
  expect(tools.brush()).toMatchObject({ size: 4, color: '#00ff00' });
  expect(tools.changes(pencil.id)).toEqual({ size: 4 });

  tools.resetPreset(pencil.id);
  flush();
  expect(tools.brush().size).toBe(6);
  expect(tools.changes(pencil.id)).toBeUndefined();

  tools.updateBrush({ size: 5, hardness: 0.2 });
  tools.savePreset();
  flush();
  expect(tools.changes(pencil.id)).toBeUndefined();
  expect(library.find(pencil.id)?.settings).toMatchObject({ size: 5, hardness: 0.2 });

  // Built-in presets are saved as new presets only.
  tools.selectPreset('builtin:soft-round', 'brush');
  tools.updateBrush({ size: 99 });
  tools.savePreset();
  expect(library.find('builtin:soft-round')?.settings.size).toBe(defaultBrush().size);
  const saved = tools.savePresetAs('Big soft', ['size', 'color']);
  flush();
  expect(tools.preset()).toBe(saved.id);
  expect(saved.settings).toMatchObject({ size: 99, color: '#00ff00' });
  expect(saved.settings).not.toHaveProperty('opacity');

  // The eraser's brush is saved as an erasing preset.
  tools.chooseTool('eraser');
  const eraser = tools.savePresetAs('Soft eraser');
  flush();
  expect(eraser.settings.tool).toBe('eraser');
  expect(tools.preset()).toBe(eraser.id);

  tools.chooseTool('brush');
  tools.updateBrush({ size: 98 });
  expect(tools.writes.last(saved.id, 'size')).toMatchObject({ writer: 'board' });
  tools.deletePreset(saved.id);
  flush();
  expect(library.find(saved.id)).toBeUndefined();
  expect(tools.preset()).toBe('builtin:soft-round');
  // A deleted preset's writes go with it.
  expect(tools.writes.latest(saved.id)).toBeUndefined();
});

it('reads the current selection and brush without subscribing, and notifies every write through the ledger', async () => {
  const { tools, library } = await setup();
  const pencil = library.add(roundPreset('Pencil', 6));
  const runs = { current: 0, version: 0 };
  createRoot((dispose) => {
    disposers.push(dispose);
    createEffect(
      () => [tools.currentSelection(), tools.currentBrush()],
      () => {
        runs.current++;
      }
    );
    createEffect(tools.writes.version, () => {
      runs.version++;
    });
  });
  flush();
  const initial = { ...runs };

  tools.updateBrush({ size: 31 });
  tools.selectPreset(pencil.id, 'brush');
  flush();
  expect(tools.selection().generation).toBe(1);
  expect(runs.current).toBe(initial.current);
  expect(runs.version).toBe(initial.version + 1);

  // A size set to the one the brush has is a write all the same: the brush keeps its values, the ledger changes.
  const size = tools.currentBrush().size;
  tools.updateBrush({ size });
  flush();
  expect(tools.brush().size).toBe(size);
  expect(runs.version).toBe(initial.version + 2);
});

it('shows a preset as it draws now, edits not yet saved included, and marks it modified until saved', async () => {
  const { tools, library } = await setup();
  const pencil = library.add(roundPreset('Pencil', 6));
  tools.selectPreset(pencil.id, 'brush');
  flush();
  expect(tools.asDrawn(pencil)).toBe(pencil);
  expect(tools.modified(pencil.id)).toBe(false);

  // A size change alone is the tool's: the sample keeps its saved size and the preset reads as unchanged.
  tools.updateBrush({ size: 40 });
  flush();
  expect(tools.asDrawn(pencil)).toBe(pencil);
  expect(tools.modified(pencil.id)).toBe(false);

  // An edit of its settings, as Brush settings → Done leaves it: the sample draws it, and the preset is marked.
  tools.updateBrush({ hardness: 0.2, opacity: 0.5 });
  flush();
  expect(tools.asDrawn(pencil).settings).toMatchObject({ hardness: 0.2, size: 6 });
  expect(tools.asDrawn(pencil).id).toBe(pencil.id);
  expect(tools.modified(pencil.id)).toBe(true);
  // Other presets are left as they are.
  const soft = library.find('builtin:soft-round')!;
  expect(tools.asDrawn(soft)).toBe(soft);
  expect(tools.modified(soft.id)).toBe(false);

  // A document edit draws with its engine.
  const engine = { id: 'abr', settings: { blendMode: 'Nrml' } } as const;
  tools.setDocumentEdit(pencil.id, '{"edited":true}', engine, []);
  flush();
  expect(tools.asDrawn(pencil)).toMatchObject({ abrDocument: '{"edited":true}', settings: { engine } });
  tools.restoreDocumentEdit(pencil.id, undefined);
  flush();
  expect(tools.asDrawn(pencil).abrDocument).toBeUndefined();

  tools.savePreset();
  flush();
  const saved = library.find(pencil.id)!;
  expect(tools.modified(pencil.id)).toBe(false);
  expect(tools.asDrawn(saved)).toBe(saved);
  expect(saved.settings).toMatchObject({ hardness: 0.2 });
});

it('tells whether a preset erases', () => {
  expect(presetErases({ settings: { tool: 'eraser' } })).toBe(true);
  expect(presetErases({ settings: { tool: 'brush' } })).toBe(false);
  const abr = (type: string) => ({ settings: { engine: { id: 'abr', settings: { values: { tool: { type } } } } } });
  expect(presetErases(abr('ErTl'))).toBe(true);
  expect(presetErases(abr('PbTl'))).toBe(false);
});

it('keeps each tool size across presets while sizes are shared', async () => {
  const { tools, library } = await setup();
  const pencil = library.add(roundPreset('Pencil', 6));
  const marker = library.add(roundPreset('Marker', 60));
  tools.setSharedSize(true);
  tools.selectPreset(pencil.id, 'brush');
  tools.updateBrush({ size: 14 });
  tools.selectPreset(marker.id, 'brush');
  flush();
  expect(tools.brush().size).toBe(14);
  expect(tools.changes(pencil.id)).toBeUndefined();

  tools.setSharedSize(false);
  tools.selectPreset(pencil.id, 'brush');
  flush();
  expect(tools.brush().size).toBe(6);
});

it('restores the stored tool state after a reload, unless the user changed it first', async () => {
  const name = crypto.randomUUID();
  const first = await setup(name);
  const ink = first.library.add(abrPreset());
  const unused = first.library.add(roundPreset('Unused', 9));
  first.tools.selectPreset(ink.id, 'brush');
  first.tools.updateBrush({ size: 1234, color: '#ff00ff' });
  first.tools.chooseTool('eraser');
  first.tools.updateBrush({ size: 70 });
  first.tools.setSharedSize(true);
  flush();
  await vi.waitFor(async () => {
    await first.storage.idle();
    const second = await setup(name);
    expect(second.tools.sharedSize()).toBe(true);
  });

  const second = await setup(name);
  // Only the presets in use are loaded.
  expect(second.library.find(unused.id)).toBeUndefined();
  expect(second.tools.tool()).toBe('eraser');
  expect(second.tools.eraser().size).toBe(70);
  second.tools.chooseTool('brush');
  flush();
  expect(second.tools.brush()).toMatchObject({ size: 1234, color: '#ff00ff', engine: { id: 'abr' } });
  expect(second.tools.changes(ink.id)).toEqual({ size: 1234 });
  expect(second.tools.presets().map(({ id }) => id)).toEqual([ink.id, 'builtin:eraser']);

  // A deleted preset's tool falls back to its default preset on reload, losing the engine with its images.
  second.library.remove(ink.id);
  await second.storage.idle();
  const third = await setup(name);
  third.tools.chooseTool('brush');
  flush();
  expect(third.tools.preset()).toBe('builtin:soft-round');
  expect(third.tools.brush().engine).toBeUndefined();

  const early = createRoot((dispose) => {
    disposers.push(dispose);
    const storage = createBrushStorage({ name, onError: vi.fn() });
    const library = createBrushLibrary({ storage });
    return createBrushTools({ library, storage });
  });
  early.updateBrush({ size: 3 });
  await early.loaded;
  flush();
  expect(early.tool()).toBe('brush');
  expect(early.brush().size).toBe(3);
});

it('merges the stored state field by field with the writes made before it lands', async () => {
  const name = crypto.randomUUID();
  const first = await setup(name);
  first.tools.updateBrush({ size: 40, opacity: 0.5, color: '#ff00ff' });
  flush();
  await first.storage.idle();

  const early = createRoot((dispose) => {
    disposers.push(dispose);
    const storage = createBrushStorage({ name, onError: vi.fn() });
    return createBrushTools({ library: createBrushLibrary({ storage }), storage });
  });
  // Written during boot: the size, and the background color. The stored opacity and color still land.
  early.updateBrush({ size: 3, backgroundColor: '#00ff00' });
  await early.loaded;
  flush();
  expect(early.brush()).toMatchObject({ size: 3, opacity: 0.5, color: '#ff00ff', backgroundColor: '#00ff00' });
  expect(early.changes('builtin:soft-round')).toMatchObject({ size: 3, opacity: 0.5 });
  expect(early.writes.last('builtin:soft-round', 'opacity')).toMatchObject({ writer: 'restore' });
  expect(early.writes.last('builtin:soft-round', 'size')).toMatchObject({ writer: 'board' });
});

it('selects a preset whose images uploaded for its slot, keeping a tool chosen while they uploaded', async () => {
  const { tools, library } = await setup();
  const ink = library.add(abrPreset());
  const pencil = library.add(roundPreset('Pencil', 4));
  // The upload of ink is dispatched; the user switches to the eraser before it lands.
  const inkChosen = tools.writes.dispatch('engine');
  tools.chooseTool('eraser');
  tools.selectPreset(ink.id, 'brush', inkChosen);
  flush();
  expect([tools.tool(), tools.slot(), tools.snapshot().slots.brush.preset]).toEqual(['eraser', 'eraser', ink.id]);

  // Another preset chosen for the slot since: the late result selects nothing.
  const late = tools.writes.dispatch('engine');
  tools.selectPreset(pencil.id, 'brush');
  tools.selectPreset(ink.id, 'brush', late);
  flush();
  expect([tools.tool(), tools.preset()]).toEqual(['brush', pencil.id]);
});

it('restores brush and eraser slots and saved overrides without their retired pressure fields', async () => {
  const name = crypto.randomUUID();
  const first = await setup(name);
  const expected = { ...defaultBrush().stroke, smooth: 17 };
  const stroke = { ...expected, minimum: 0.2, maximum: 0.6, firmness: 3 };
  const brush = { ...defaultBrush(), stroke };
  first.storage.writeState({
    version: 2,
    slots: {
      brush: { preset: 'builtin:soft-round', brush },
      eraser: { preset: 'builtin:eraser', brush }
    },
    eraserMode: 'preset',
    changes: { inactive: { stroke, flow: 0.4 } },
    colors: {}
  });
  await first.storage.idle();

  const restored = await setup(name);
  flush();
  expect(restored.tools.brush().stroke).toEqual(expected);
  expect(restored.tools.eraser().stroke).toEqual(expected);
  expect(restored.tools.changes('inactive')).toEqual({ stroke: expected, flow: 0.4 });
  await restored.storage.idle();
  expect(JSON.stringify(await restored.storage.readState())).not.toMatch(/minimum|maximum|firmness/);
});

it('reopens both converted round slots using the document and keeps the legacy brush for rollback', async () => {
  const name = crypto.randomUUID();
  const first = await setup(name);
  const legacy = { ...defaultBrush(), size: 4 };
  first.storage.writeState({
    version: 2,
    slots: {
      brush: { preset: 'builtin:soft-round', brush: legacy },
      eraser: { preset: 'builtin:eraser', brush: legacy }
    },
    colors: {},
    changes: { 'builtin:soft-round': { size: 4 } }
  });
  await first.storage.idle();

  const second = await setup(name);
  flush();
  await second.storage.idle();
  type Stored = { slots: Record<'brush' | 'eraser', { nativeDocument: string; brush: Brush }> };
  const converted = (await second.storage.readState()) as Stored;
  for (const entry of Object.values(converted.slots)) {
    expect(JSON.parse(entry.nativeDocument).definition.size).toBe(4);
    expect(entry.brush.size).toBe(4);
  }

  converted.slots.brush.brush.size = 50;
  second.storage.writeState(converted);
  await second.storage.idle();
  const third = await setup(name);
  flush();
  expect(third.tools.brush().size).toBe(4);
  expect(third.tools.changes('builtin:soft-round')).toEqual({ size: 4 });
  await third.storage.idle();
  const reopened = (await third.storage.readState()) as Stored;
  expect(reopened.slots.brush.nativeDocument).toBe(converted.slots.brush.nativeDocument);
});

async function setup(name?: string, clear?: (brush: Brush) => Brush | undefined) {
  const assembled = createRoot((dispose) => {
    disposers.push(dispose);
    const storage = name === undefined ? undefined : createBrushStorage({ name, onError: vi.fn() });
    const library = createBrushLibrary({ storage });
    return { storage: storage!, library, tools: createBrushTools({ library, storage, clear }) };
  });
  await assembled.tools.loaded;
  return assembled;
}

function roundPreset(name: string, size: number, tool: Brush['tool'] = 'brush'): Omit<BrushPreset, 'id'> {
  return { name, settings: { tool, hardness: 0.8, spacing: 0.1, size }, resourceIds: [] };
}

function abrPreset(): Omit<BrushPreset, 'id'> {
  return {
    name: 'Ink',
    settings: { engine: { id: 'abr', settings: {} }, tool: 'brush', spacing: 0.1, size: 2500 },
    resourceIds: ['tip']
  };
}

it('restores the sampled slot document on the second load and retains its legacy brush', async () => {
  const { webcrypto } = await import('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  try {
    const name = crypto.randomUUID();
    const first = await setup(name);
    const legacy = { ...defaultBrush(), size: 9, engine: { id: legacySampledId, settings: { tipId: 'mask' } } };
    await first.storage.putPreset(
      {
        id: 'nib',
        name: 'Nib',
        created: 1,
        resourceIds: ['mask'],
        settings: { ...legacy, size: 17 }
      },
      [{ id: 'mask', width: 1, height: 1, format: 'r8unorm', pixels: Uint8Array.of(255) }]
    );
    first.storage.writeState({ version: 2, slots: { brush: { preset: 'nib', brush: legacy } }, colors: {} });
    await first.storage.idle();
    let document: string | undefined;
    for (let run = 0; run < 2; run++) {
      const reader = await setup(name);
      flush();
      expect(reader.tools.brush()).toMatchObject({ size: 9, engine: { id: 'abr' } });
      await reader.storage.idle();
      const state = (await reader.storage.readState()) as {
        slots: { brush: { sampledDocument: string; brush: Brush } };
      };
      expect(state.slots.brush.brush).toEqual(legacy);
      expect(JSON.parse(state.slots.brush.sampledDocument).definition.size).toBe(9);
      if (document) {
        expect(state.slots.brush.sampledDocument).toBe(document);
      }
      document = state.slots.brush.sampledDocument;
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
