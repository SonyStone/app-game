// @vitest-environment jsdom
import type { BrushResource } from '@app-game/abr-paint/resources';
import { defaultBrush } from '@app-game/paint-core/brush';
import { defaultStrokeSettings } from '@app-game/paint-core/strokeSettings';
import { supportsPaintSymmetry } from '@app-game/paint-core/symmetry';
import 'fake-indexeddb/auto';
import { createEffect, createMemo, createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { builtInPresets, type BrushPreset } from './brushPresets';
import { createBrushLibrary } from './createBrushLibrary';
import { createBrushStorage } from './createBrushStorage';
import { legacySampledId } from './nativeDocument';

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
});

it('stores user presets and loads them lazily, one at a time or as a list, without their images', async () => {
  const name = crypto.randomUUID();
  const first = open(name);
  const sample = (name: string, resourceIds: string[] = []) => ({
    ...preset(name, resourceIds),
    settings: { size: 20 }
  });
  const ink = first.library.add(sample('Ink', ['tip']), [image('tip')]);
  const imported = await first.library.importPreset({ ...sample('Imported'), source: 'abr:1' }, [image('abr')]);
  const marker = first.library.add(sample('Marker'));
  first.library.update(ink.id, { name: 'Fine ink' });
  first.library.remove(marker.id);
  // Importing the same source again replaces the earlier import in place.
  const replaced = await first.library.importPreset({ ...sample('Imported again'), source: 'abr:1' }, [image('abr')]);
  expect(replaced.id).toBe(imported.id);
  flush();
  const builtInNames = builtInPresets.map(({ name }) => name);
  expect(first.library.presets().map(({ name }) => name)).toEqual([...builtInNames, 'Fine ink', 'Imported again']);
  await first.storage.idle();

  const second = open(name);
  const readResources = vi.spyOn(second.storage, 'readResources');
  expect(second.library.find(ink.id)).toBeUndefined();
  expect((await second.library.load(ink.id))?.name).toBe('Fine ink');
  flush();
  expect(second.library.presets().map(({ name }) => name)).toEqual([...builtInNames, 'Fine ink']);
  await second.library.loadAll();
  flush();
  expect(second.library.presets().map(({ name }) => name)).toEqual([...builtInNames, 'Fine ink', 'Imported again']);
  expect(readResources).not.toHaveBeenCalled();

  const resources = (await second.library.resources(second.library.find(ink.id)!))._unsafeUnwrap();
  // fake-indexeddb clones into Node's realm, so compare the bytes rather than the jsdom `Uint8Array`.
  expect(resources.map(({ id, pixels }) => [id, [...pixels]])).toEqual([['tip', [1, 2, 3, 4]]]);
  expect(readResources).toHaveBeenCalledExactlyOnceWith(['tip']);
  expect(await second.library.load(marker.id)).toBeUndefined();
});

it('publishes all stored presets as one change and keeps the list between changes', async () => {
  const name = crypto.randomUUID();
  const first = open(name);
  for (const label of ['One', 'Two', 'Three']) {
    first.library.add(preset(label));
  }

  await first.storage.idle();
  const { library } = open(name);
  const seen: number[] = [];
  createRoot((dispose) => {
    disposers.push(dispose);
    const count = createMemo(() => library.presets().length - builtInPresets.length);
    createEffect(count, (value) => void seen.push(value));
  });
  flush();
  await library.loadAll();
  flush();
  expect(seen).toEqual([0, 3]);
  expect(library.presets()).toBe(library.presets());

  const before = library.presets();
  library.remove(library.presets().at(-1)!.id);
  expect(library.presets()).toHaveLength(before.length - 1);
});

it('shows commands a preset added in the same event and tracking readers created then the published list', () => {
  const { library } = open(crypto.randomUUID());
  flush();

  const added = library.add(preset('Fresh'));
  expect(library.find(added.id)?.name).toBe('Fresh');
  const names = createRoot((dispose) => {
    disposers.push(dispose);
    return createMemo(() => library.presets().map(({ name }) => name), { lazy: true });
  });
  expect(names()).not.toContain('Fresh');

  flush();
  expect(names()).toContain('Fresh');
});

it('migrates each round preset once and leaves a failed record usable', async () => {
  const name = crypto.randomUUID();
  const onError = vi.fn();
  const { storage } = open(name);
  const good = { id: 'fine', name: 'Fine', settings: { size: 4, pressureFlow: true }, resourceIds: [], created: 1 };
  const broken = { ...good, id: 'bad', settings: { size: 0 }, created: 2 };
  await storage.putPreset(good);
  await storage.putPreset(broken);

  for (let run = 0; run < 2; run++) {
    const reader = open(name, { onError });
    const write = vi.spyOn(reader.storage, 'putPreset');
    await Promise.all([reader.library.load(good.id), reader.library.loadAll()]);
    flush();
    expect(
      reader.library
        .presets()
        .slice(-2)
        .map((preset) => preset.id)
    ).toEqual(['fine', 'bad']);
    expect(reader.library.find('fine')?.settings).toEqual(good.settings);
    expect(reader.library.find('bad')?.settings).toEqual(broken.settings);
    expect(reader.library.find('bad')?.nativeDocument).toBeUndefined();
    expect(write).toHaveBeenCalledTimes(run === 0 ? 1 : 0);
    expect(onError).toHaveBeenCalledTimes(run + 1);
  }

  const saved = await storage.readPreset('fine');
  expect(saved).toMatchObject(good);
  expect(JSON.parse(saved!.nativeDocument!)).toMatchObject({ id: good.id, definition: { size: 4 } });
});

it('drops retired pressure fields when loading one preset or listing the library', async () => {
  const { library, storage } = open(crypto.randomUUID());
  const expected = { ...defaultStrokeSettings(), stabilizer: 14 };
  const stroke = { ...expected, minimum: 0.2, maximum: 0.6, firmness: 3 };
  await storage.putPreset({ ...preset('Ink'), id: 'ink', created: 1, settings: { stroke } });

  expect((await storage.readPresets())[0]?.settings.stroke).toEqual(expected);
  expect((await library.load('ink'))?.settings.stroke).toEqual(expected);
  const write = vi.spyOn(storage, 'putPreset');
  library.update('ink', { name: 'New ink' });
  expect(write.mock.calls[0]?.[0].settings.stroke).toEqual(expected);
});

it('deletes a shared image with its last preset, and reads evicted images again', async () => {
  const name = crypto.randomUUID();
  const { library, storage } = open(name, { imageBudget: 4 });
  const first = library.add(preset('First', ['tip']), [image('tip')]);
  const second = library.add(preset('Second', ['tip']));
  const other = library.add(preset('Other', ['other']), [image('other')]);
  await storage.idle();

  const readResources = vi.spyOn(storage, 'readResources');
  // Written images are evictable: reading `other` evicts `tip` from the four-byte budget.
  expect((await library.resources(other))._unsafeUnwrap()).toHaveLength(1);
  expect((await library.resources(second))._unsafeUnwrap()).toHaveLength(1);
  expect(readResources).toHaveBeenCalledExactlyOnceWith(['tip']);

  library.remove(first.id);
  await storage.idle();
  expect(await storage.readResources(['tip'])).toHaveLength(1);
  library.remove(second.id);
  await storage.idle();
  expect(await storage.readResources(['tip'])).toBeUndefined();
  expect(await storage.readResources(['other'])).toHaveLength(1);

  const reopened = open(name);
  const missing = { ...first, id: 'missing' };
  expect((await reopened.library.resources(missing))._unsafeUnwrapErr()).toMatchObject({
    kind: 'brush',
    code: 'storage'
  });
});

it('gives a brush all its images when loading others meanwhile evicts the ones it had', async () => {
  const { library, storage } = open(crypto.randomUUID(), { imageBudget: 4 });
  const both = library.add(preset('Both', ['tip', 'texture']), [image('tip'), image('texture')]);
  const other = library.add(preset('Other', ['other']), [image('other')]);
  const tip = library.add(preset('Tip', ['tip']));
  await storage.idle();
  await library.resources(tip);

  // The other brush's image arrives first and takes the four-byte budget from the tip at hand.
  const [, loaded] = await Promise.all([library.resources(other), library.resources(both)]);
  expect(loaded._unsafeUnwrap().map(({ id }) => id)).toEqual(['tip', 'texture']);
});

it('keeps built-in presets read-only, keeps unsaved images in memory, and reports storage failures once', async () => {
  const onError = vi.fn();
  const { library, storage } = open(crypto.randomUUID(), { onError, imageBudget: 0 });
  library.update('builtin:soft-round', { name: 'Renamed' });
  library.remove('builtin:eraser');
  expect(library.find('builtin:soft-round')?.name).toBe('Soft round');
  expect(library.find('builtin:eraser')).toBeDefined();

  // Functions cannot be cloned into IndexedDB.
  const broken = library.add({ ...preset('Broken', ['tip']), settings: { engine: { id: 'x', settings: () => {} } } }, [
    image('tip')
  ]);
  library.add({ ...preset('Also broken'), settings: { engine: { id: 'x', settings: () => {} } } });
  await storage.idle();
  expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'brush', code: 'storage' }));
  flush();
  expect(library.presets().map(({ name }) => name)).toContain('Also broken');
  expect((await library.resources(broken))._unsafeUnwrap()).toHaveLength(1);
});

function open(name: string, options: { onError?: () => void; imageBudget?: number } = {}) {
  return createRoot((dispose) => {
    disposers.push(dispose);
    const storage = createBrushStorage({ name, onError: options.onError ?? vi.fn() });
    return {
      storage,
      library: createBrushLibrary({ storage, imageBudget: options.imageBudget, onError: options.onError })
    };
  });
}

function preset(name: string, resourceIds: string[] = []): Omit<BrushPreset, 'id'> {
  return { name, settings: { size: 20 }, resourceIds };
}

function image(id: string): BrushResource {
  return { id, width: 2, height: 2, format: 'r8unorm', pixels: new Uint8Array([1, 2, 3, 4]) };
}

it('migrates sampled coverage once, preserving the old resource and reporting a missing sample', async () => {
  const { webcrypto } = await import('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  try {
    const name = crypto.randomUUID();
    const onError = vi.fn();
    const { storage } = open(name);
    const original = {
      ...preset('Nib', ['tip']),
      settings: { engine: { id: legacySampledId, settings: { tipId: 'tip' } }, size: 20 },
      id: 'nib',
      created: 1
    };
    await storage.putPreset(original, [image('tip')]);
    await storage.putPreset({ ...original, id: 'bad', created: 2, resourceIds: [] });
    for (let run = 0; run < 2; run++) {
      const reader = open(name, { onError });
      const write = vi.spyOn(reader.storage, 'putPreset');
      await Promise.all([reader.library.load('nib'), reader.library.loadAll()]);
      const migrated = reader.library.find('nib')!;
      expect(migrated.settings.engine?.id).toBe('abr');
      expect(supportsPaintSymmetry({ ...defaultBrush(), ...migrated.settings })).toBe(true);
      const failed = reader.library.find('bad')!;
      expect(failed.unavailable).toContain('Missing native tip');
      expect((await reader.library.resources(failed))._unsafeUnwrapErr().message).toBe(failed.unavailable);
      expect(failed.settings).toEqual(original.settings);
      expect(write).toHaveBeenCalledTimes(run ? 0 : 1);
      expect(onError).toHaveBeenCalledTimes(run + 1);
    }
    expect(await storage.readPreset('nib')).toMatchObject(original);
    expect(await storage.readResources(['tip'])).toHaveLength(1);
    // Earlier versions cached a selection pointing at the source digest and had no enlarged mask on disk.
    const saved = (await storage.readPreset('nib'))!;
    const projection = saved.sampledDocument!;
    const digest = projection.assetIds![0]!;
    const engine = projection.settings.engine!;
    await storage.putPreset({
      ...saved,
      sampledDocument: {
        ...projection,
        resourceIds: [digest],
        settings: {
          ...projection.settings,
          engine: { ...engine, settings: { ...(engine.settings as object), tipId: digest } }
        }
      }
    });
    const reopened = open(name);
    const nib = (await reopened.library.load('nib'))!;
    const [working] = (await reopened.library.resources(nib))._unsafeUnwrap();
    expect(working).toMatchObject({ id: nib.resourceIds[0], width: 128, height: 128 });
    expect((await reopened.library.assets(nib))._unsafeUnwrap()[0]).toMatchObject({ id: digest, width: 2, height: 2 });
  } finally {
    vi.unstubAllGlobals();
  }
});
