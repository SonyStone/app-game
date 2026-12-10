// @vitest-environment jsdom
import type { BrushAsset } from '@app-game/abr-brush/library';
import type { AbrBrushSettings } from '@app-game/abr-paint/engine';
import { initAbr, pixels } from '@app-game/abr-parser';
import { brushSchema, parseDocument } from '@app-game/paint-core/paintbrush/document';
import 'fake-indexeddb/auto';
import { err, ok } from 'neverthrow';
import { Blob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { createRoot, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBrushSettingsEditor, createBrushTools } from '../../features/brush';
import { getBrushSetting } from '../../features/brush-editor';
import {
  createBrushLibrary,
  createBrushStorage,
  loadAbrConversion,
  loadPaintbrushFile,
  resolveDocument
} from '../../features/brush-library';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  dispatchPropertyWrite,
  type PaintOperatorSession
} from '../../features/operators';
import { createPaintProperties } from '../../features/properties';
import { engineError } from '../../shared/errors';
import type { LegoServices } from './LegoServices';
import { brushValueProjections } from './parts/brushChannels';

const { convertAbr } = await loadAbrConversion();
const { exportPaintbrush, importPaintbrush } = await loadPaintbrushFile();

const disposers: (() => void)[] = [];
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('Blob', Blob);
  await initAbr();
});
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.unstubAllGlobals();
});

const photoshopAsset: BrushAsset = {
  id: 'computed',
  name: 'Computed',
  source: { format: 'photoshop-abr/v1', bytes: new Uint8Array() },
  resources: [],
  preset: { kind: 'brush', sourceId: 'one', tip: { kind: 'computed', diameter: pixels(30) } }
};

/** A brush editing scope over the library stored under `name`, as the app has it. */
function open(name: string) {
  return createRoot((dispose) => {
    disposers.push(dispose);
    const onError = vi.fn();
    const operatorErrors = vi.fn();
    const storage = createBrushStorage({ name, onError });
    const library = createBrushLibrary({ storage, onError });
    const tools = createBrushTools({ library, storage });
    const engine = { putResources: vi.fn(async () => ok(undefined)) };
    const editor = createBrushSettingsEditor({ tools, brush: tools.brush, library, engine });
    // What the board's parts read and write: the studio's settings as properties over the editor, edited through
    // the session's brush.setSetting operator.
    const owners = { tools, brushSettings: editor } as unknown as PaintOperatorSession;
    const services = {
      properties: createPaintProperties(owners, { state: () => ({ nodes: [] }) }),
      operators: createOperatorDispatcher(owners, createOperatorRegistry(createPaintOperators()), {
        onError: operatorErrors
      })
    } as unknown as LegoServices;
    return { storage, library, tools, editor, services, onError, engine, operatorErrors };
  });
}

/** Writes `value` to the studio row `id` and waits for the edit to be published. */
async function studio(s: ReturnType<typeof open>, id: string, value: number | boolean | string) {
  const setting = getBrushSetting(id)!;
  const view = s.editor.view()!;
  await s.editor.update(
    setting.kind === 'number'
      ? setting.write(view, value as number)
      : setting.kind === 'toggle'
        ? setting.write(view, value as boolean)
        : setting.write(view, value as string)
  );
  flush();
  expect(s.editor.editError()).toBe('');
}

/** The value the studio row `id` shows now. */
function row(s: ReturnType<typeof open>, id: string) {
  return getBrushSetting(id)!.read(s.editor.view()!);
}

/** The board's part projection for the studio row `id`. */
function part(id: string) {
  const entry = brushValueProjections.find((candidate) => candidate.id === `brush:${id}`)!;
  const staticPath = entry.path as Exclude<typeof entry.path, (...args: never[]) => unknown>;
  return {
    read: (services: LegoServices) => services.properties.bind(staticPath).read(),
    write: (services: LegoServices, value: number) =>
      dispatchPropertyWrite(services.operators, services.properties.bind(staticPath), value, 'part')
  };
}

/** What the renderer receives for the brush document the studio shows now. */
async function rendered(s: ReturnType<typeof open>) {
  const view = s.editor.view()!;
  const resolved = await resolveDocument(view.document, new Map(), s.tools.brush());
  return {
    brush: resolved.brush!,
    values: (resolved.settings?.engine?.settings as AbrBrushSettings | undefined)?.values
  };
}

it('edits both ribbon nib controls and preserves them in a saved and exported copy', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:ribbon', 'brush');
  flush();
  const checkpoint = s.editor.checkpoint();
  expect(row(s, 'ribbon-nib-angle')).toBe(-35);
  expect(row(s, 'ribbon-nib-aspect')).toBe(15);
  await studio(s, 'ribbon-nib-angle', 71);
  await studio(s, 'ribbon-nib-aspect', 6);
  const selection = { id: 'ribbon', settings: { nibAngle: 71, nibAspect: 0.06 } };
  expect((await rendered(s)).brush.engine).toEqual(selection);
  s.tools.selectPreset('builtin:soft-round', 'brush');
  s.tools.selectPreset('builtin:ribbon', 'brush');
  flush();
  expect(s.tools.brush().engine).toEqual(selection);
  // The checkpoint predates leaving ribbon and choosing it again; the dialog takes a new one on every selection change.
  expect(await s.editor.saveAs('Fine ribbon', checkpoint)).toBe(false);
  expect(await s.editor.saveAs('Fine ribbon', s.editor.checkpoint())).toBe(true);
  const copy = s.library.find(s.tools.preset())!;
  expect(copy.settings.engine).toEqual(selection);
  const target = open(crypto.randomUUID());
  expect((await importPaintbrush(await exportPaintbrush(copy, []), target.library)).rejected).toEqual([]);
  expect(target.library.find(copy.id)?.settings.engine).toEqual(selection);
});

it('keeps the shared settings of a round brush and a Photoshop preset as one value in the studio, on the board and for the renderer', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  const item = await convertAbr(photoshopAsset);
  const preset = await s.library.importPreset({ ...item.preset, source: 'abr:computed' }, item.resources);
  for (const id of ['builtin:soft-round', preset.id]) {
    s.tools.selectPreset(id, 'brush');
    flush();
    const photoshop = id === preset.id;

    // Size: the studio row is the board's Size.
    await studio(s, 'size', 64);
    expect(s.tools.brush().size).toBe(64);
    expect((await rendered(s)).brush.size).toBe(64);
    s.tools.updateBrush({ size: 80 });
    flush();
    expect(row(s, 'size')).toBe(80);
    expect((await rendered(s)).brush.size).toBe(80);
    await studio(s, 'abr-tip-angle', 10);
    expect(s.tools.brush().size).toBe(80);

    // Opacity: the studio row is the board's Opacity.
    await studio(s, 'opacity', 40);
    expect(s.tools.brush().opacity).toBeCloseTo(0.4);
    s.tools.updateBrush({ opacity: 0.7 });
    flush();
    expect(row(s, 'opacity')).toBeCloseTo(70);
    expect((await rendered(s)).brush.opacity).toBeCloseTo(0.7);

    // Flow, hardness and spacing: the board's parts and the studio rows are one.
    for (const [key, value] of [
      ['flow', 55],
      ['hardness', 30],
      ['spacing', 20]
    ] as const) {
      await studio(s, key, value);
      expect(part(key).read(s.services), key).toBeCloseTo(value);
      await part(key).write(s.services, value + 5);
      flush();
      expect(row(s, key), key).toBeCloseTo(value + 5);
      const { brush, values } = await rendered(s);
      const drawn = photoshop && key !== 'flow' ? values![key] : brush[key] * 100;
      expect(drawn, key).toBeCloseTo(value + 5);
      expect(photoshop ? s.tools.brush().engine?.id : s.tools.brush()[key] * 100, key).toBe(photoshop ? 'abr' : drawn);
    }
  }

  // A round brush's pressure on size is Shape dynamics under Pen pressure.
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  expect(s.tools.brush().pressureSize).toBe(true);
  await studio(s, 'abr-shapeDynamics-useShapeDynamics', false);
  expect(s.tools.brush().pressureSize).toBe(false);
  expect(s.tools.brush().engine).toBeUndefined();
  expect((await rendered(s)).brush.pressureSize).toBe(false);
});

it('moves Soft round to the ABR renderer with scattering, and Cancel restores the document it opened with', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  const checkpoint = s.editor.checkpoint();
  await studio(s, 'abr-scattering-useScattering', true);
  await studio(s, 'abr-scattering-scatter', 150);
  expect(s.tools.brush().engine?.id).toBe('abr');
  expect(s.editor.view()!.photoshopPath).toBe(true);
  expect(s.editor.changedSince(checkpoint)).toBe(true);

  await studio(s, 'abr-scattering-useScattering', false);
  expect(s.tools.brush().engine).toBeUndefined();
  expect(row(s, 'abr-scattering-scatter')).toBe(150);
  await studio(s, 'abr-scattering-useScattering', true);
  expect(row(s, 'abr-scattering-scatter')).toBe(150);

  s.editor.revert(checkpoint);
  flush();
  expect(s.tools.brush().engine).toBeUndefined();
  expect(s.tools.documentEdit('builtin:soft-round')).toBeUndefined();
  expect(row(s, 'abr-scattering-useScattering')).toBe(false);
  expect(row(s, 'abr-scattering-scatter')).toBe(0);
  expect(s.editor.changedSince(checkpoint)).toBe(false);
});

it('saves a round brush with scattering on as a copy that survives reload, export and re-import', async () => {
  const db = crypto.randomUUID();
  const s = open(db);
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  await studio(s, 'abr-scattering-useScattering', true);
  await studio(s, 'abr-scattering-scatter', 150);
  await studio(s, 'size', 48);
  const copy = s.tools.savePresetAs('Scattered round');
  flush();
  expect(copy.settings.engine?.id).toBe('abr');
  await s.storage.idle();

  const reopened = open(db);
  const saved = (await reopened.library.load(copy.id))!;
  expect(saved.abrDocument).toBeDefined();
  const document = parseDocument(saved.abrDocument!, brushSchema);
  expect(document.definition.size).toBe(48);
  expect(document.definition.extensions?.['photoshop.scattering.v1']?.value).toMatchObject({
    scatteringEnabled: true,
    'scatterDynamics.jitter': 150
  });
  expect(document.definition.extensions?.['paint.abr-host.v1']).toBeUndefined();
  await reopened.tools.loaded;
  reopened.tools.selectPreset(copy.id, 'brush');
  flush();
  expect(reopened.tools.brush().engine?.id).toBe('abr');
  expect(row(reopened, 'abr-scattering-scatter')).toBe(150);
  expect(row(reopened, 'size')).toBe(48);

  const bytes = await exportPaintbrush(saved, (await reopened.library.assets(saved))._unsafeUnwrap());
  const other = open(crypto.randomUUID());
  expect((await importPaintbrush(bytes, other.library)).rejected).toEqual([]);
  const imported = other.library.find(copy.id)!;
  expect(imported.settings.engine?.id).toBe('abr');
  const resolved = await resolveDocument(parseDocument(imported.abrDocument!, brushSchema), new Map());
  expect(resolved).toMatchObject({ path: 'abr', status: 'supported' });
  expect((resolved.settings!.engine!.settings as AbrBrushSettings).values.scattering.scatter).toBe(150);
});

it('saves a round brush with scattering dormant as one that draws round and keeps the values', async () => {
  const db = crypto.randomUUID();
  const s = open(db);
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  await studio(s, 'abr-scattering-useScattering', true);
  await studio(s, 'abr-scattering-scatter', 150);
  await studio(s, 'abr-scattering-useScattering', false);
  const copy = s.tools.savePresetAs('Dormant round');
  flush();
  expect(copy.settings.engine).toBeUndefined();
  await s.storage.idle();

  const reopened = open(db);
  await reopened.library.load(copy.id);
  await reopened.tools.loaded;
  reopened.tools.selectPreset(copy.id, 'brush');
  flush();
  expect(reopened.tools.brush().engine).toBeUndefined();
  expect(row(reopened, 'abr-scattering-useScattering')).toBe(false);
  expect(row(reopened, 'abr-scattering-scatter')).toBe(150);
  await studio(reopened, 'abr-scattering-useScattering', true);
  expect(reopened.tools.brush().engine?.id).toBe('abr');
});

it('saves the edited brush as a new brush, goes on with it, and leaves the one it came from as it was', async () => {
  const db = crypto.randomUUID();
  const s = open(db);
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  // Changed on the board before the studio opened: the original keeps this change, and only this one.
  s.tools.updateBrush({ size: 40 });
  flush();
  const before = s.tools.rememberedChanges('builtin:soft-round');
  expect(before).toMatchObject({ size: 40 });
  const checkpoint = s.editor.checkpoint();
  await studio(s, 'abr-scattering-useScattering', true);
  await studio(s, 'abr-scattering-scatter', 150);
  await studio(s, 'size', 48);

  expect(await s.editor.saveAs('Soft round 2', checkpoint)).toBe(true);
  flush();
  const copy = s.library.find(s.tools.preset())!;
  expect(copy.id).not.toBe('builtin:soft-round');
  expect(copy).toMatchObject({ name: 'Soft round 2', derivedFrom: 'builtin:soft-round' });
  expect(copy.settings.engine?.id).toBe('abr');
  expect(
    parseDocument(copy.abrDocument!, brushSchema).definition.extensions?.['photoshop.scattering.v1']?.value
  ).toMatchObject({ scatteringEnabled: true, 'scatterDynamics.jitter': 150 });
  // The studio goes on with the copy as saved.
  expect(row(s, 'abr-scattering-useScattering')).toBe(true);
  expect(row(s, 'size')).toBe(48);
  expect(s.editor.changedSince(s.editor.checkpoint())).toBe(false);
  expect(s.editor.editError()).toBe('');

  // The original has neither the studio's document edit nor its changes, only what it had before.
  expect(s.tools.documentEdit('builtin:soft-round')).toBeUndefined();
  expect(s.tools.rememberedChanges('builtin:soft-round')).toEqual(before);
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  expect(s.tools.brush().engine).toBeUndefined();
  expect(row(s, 'abr-scattering-useScattering')).toBe(false);
  expect(row(s, 'size')).toBe(40);

  // Both survive a reload as they were left.
  s.tools.selectPreset(copy.id, 'brush');
  flush();
  await s.storage.idle();
  const reopened = open(db);
  await reopened.tools.loaded;
  flush();
  expect(reopened.tools.preset()).toBe(copy.id);
  expect(reopened.tools.brush().engine?.id).toBe('abr');
  expect(row(reopened, 'abr-scattering-scatter')).toBe(150);
  expect(reopened.tools.documentEdit('builtin:soft-round')).toBeUndefined();
  reopened.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  expect(reopened.tools.brush().engine).toBeUndefined();
  expect(row(reopened, 'size')).toBe(40);
});

it('leaves the ribbon nib on the copy saved as new and the original at its checkpoint angle', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:ribbon', 'brush');
  flush();
  const checkpoint = s.editor.checkpoint();
  expect(row(s, 'ribbon-nib-angle')).toBe(-35);
  await studio(s, 'ribbon-nib-angle', 71);

  expect(await s.editor.saveAs('Steep nib', checkpoint)).toBe(true);
  flush();
  expect(row(s, 'ribbon-nib-angle')).toBe(71);
  s.tools.selectPreset('builtin:ribbon', 'brush');
  flush();
  expect(row(s, 'ribbon-nib-angle')).toBe(-35);
});

it('remembers the eraser’s own flow on a preset both tools use after a reload', async () => {
  const db = crypto.randomUUID();
  const s = open(db);
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  s.tools.selectPreset('builtin:soft-round', 'eraser');
  s.tools.updateBrush({ flow: 0.74 });
  flush();
  expect(s.tools.brush().flow).toBe(0.74);
  await s.storage.idle();

  const reopened = open(db);
  await reopened.tools.loaded;
  flush();
  expect(reopened.tools.brush().flow).toBe(0.74);
  // The brush on the same preset draws with its own flow; the preset remembers the eraser's, the last one changed.
  reopened.tools.selectPreset('builtin:ribbon', 'eraser');
  reopened.tools.selectPreset('builtin:soft-round', 'eraser');
  flush();
  expect(reopened.tools.brush().flow).toBe(0.74);
});

it('keeps a saved preset’s color after a reload when another tool changed the foreground', async () => {
  const db = crypto.randomUUID();
  const s = open(db);
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  s.tools.updateBrush({ color: '#ff0000' });
  const red = s.tools.savePresetAs('Red', ['tip', 'color']);
  expect(red.settings.color).toBe('#ff0000');
  s.tools.selectPreset(red.id, 'eraser');
  s.tools.selectPreset('builtin:soft-round', 'brush');
  s.tools.updateBrush({ color: '#0000ff' });
  flush();
  await s.storage.idle();

  const reopened = open(db);
  await reopened.tools.loaded;
  flush();
  reopened.tools.selectPreset(red.id, 'eraser');
  flush();
  expect(reopened.tools.brush().color).toBe('#ff0000');
});

it('saves nothing and changes nothing when storage refuses the new brush', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  const checkpoint = s.editor.checkpoint();
  await studio(s, 'abr-scattering-useScattering', true);
  const edit = s.tools.documentEdit('builtin:soft-round');
  const count = s.library.presets().length;
  vi.spyOn(s.storage, 'putPreset').mockResolvedValue(false);

  expect(await s.editor.saveAs('Soft round 2', checkpoint)).toBe(false);
  flush();
  expect(s.editor.editError()).toBe('“Soft round 2” could not be saved on this device.');
  expect(s.tools.preset()).toBe('builtin:soft-round');
  expect(s.library.presets()).toHaveLength(count);
  expect(s.tools.documentEdit('builtin:soft-round')).toBe(edit);
  expect(row(s, 'abr-scattering-useScattering')).toBe(true);
  // Cancel still returns to the brush the studio opened with.
  s.editor.revert(checkpoint);
  flush();
  expect(s.tools.brush().engine).toBeUndefined();
});

it('waits for the edit still resolving, and saves nothing when its images could not be uploaded', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  const checkpoint = s.editor.checkpoint();
  const count = s.library.presets().length;
  s.engine.putResources.mockResolvedValueOnce(err(engineError('failed', 'The GPU refused the masks')) as never);
  const view = s.editor.view()!;
  const pending = s.editor.update(getBrushSetting('abr-scattering-useScattering')!.write(view, true as never));

  expect(await s.editor.saveAs('Soft round 2', checkpoint)).toBe(false);
  expect(await pending).toBe(false);
  flush();
  expect(s.editor.editError()).toBe('The GPU refused the masks');
  expect(s.tools.preset()).toBe('builtin:soft-round');
  expect(s.library.presets()).toHaveLength(count);
});

it('saves a brush with a computed second tip switched on as a copy that survives reload, export and re-import', async () => {
  const db = crypto.randomUUID();
  const s = open(db);
  await s.tools.loaded;
  const item = await convertAbr(photoshopAsset);
  const preset = await s.library.importPreset({ ...item.preset, source: 'abr:computed' }, item.resources);
  for (const id of ['builtin:soft-round', preset.id]) {
    s.tools.selectPreset(id, 'brush');
    flush();
    await studio(s, 'abr-dualBrush-useDualBrush', true);
    await studio(s, 'abr-dualBrush-diameter', 18);
    await studio(s, 'abr-dualBrush-hardness', 40);
    expect(s.tools.brush().engine?.id, id).toBe('abr');
    const dualId = (s.tools.brush().engine!.settings as AbrBrushSettings).dualId;
    expect(dualId, id).toBeDefined();
    expect(s.engine.putResources).toHaveBeenLastCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: dualId })])
    );
    const copy = s.tools.savePresetAs('Dual ' + id);
    flush();
    expect(copy.settings.engine?.id, id).toBe('abr');
    await s.storage.idle();

    const reopened = open(db);
    const saved = (await reopened.library.load(copy.id))!;
    // The second tip is generated from its parameters, so the document stores no image for it.
    const document = parseDocument(saved.abrDocument!, brushSchema);
    expect(Object.keys(document.definition.resources ?? {}), id).not.toContain('secondary');
    await reopened.tools.loaded;
    reopened.tools.selectPreset(copy.id, 'brush');
    flush();
    expect(reopened.tools.brush().engine?.id, id).toBe('abr');
    expect(row(reopened, 'abr-dualBrush-useDualBrush'), id).toBe(true);
    expect(row(reopened, 'abr-dualBrush-diameter'), id).toBe(18);
    expect(row(reopened, 'abr-dualBrush-hardness'), id).toBe(40);

    const bytes = await exportPaintbrush(saved, (await reopened.library.assets(saved))._unsafeUnwrap());
    const other = open(crypto.randomUUID());
    expect((await importPaintbrush(bytes, other.library)).rejected).toEqual([]);
    const imported = other.library.find(copy.id)!;
    expect(imported.settings.engine?.id, id).toBe('abr');
    const resolved = await resolveDocument(
      parseDocument(imported.abrDocument!, brushSchema),
      new Map((await other.library.assets(imported))._unsafeUnwrap().map((image) => [image.id, image]))
    );
    expect(resolved, id).toMatchObject({ path: 'abr', status: 'supported' });
    const settings = resolved.settings!.engine!.settings as AbrBrushSettings;
    expect(settings.values.useDualBrush, id).toBe(true);
    expect(settings.values.dualBrush, id).toMatchObject({ diameter: 18, hardness: 40 });
    expect(settings.dualId, id).toBe(dualId);
  }
});

it('keeps a size set while an edit’s images upload, and publishes only the settings the edit changed', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  s.tools.updateBrush({ size: 32 });
  flush();
  let release!: () => void;
  s.engine.putResources.mockImplementationOnce(
    () => new Promise((resolve) => (release = () => resolve(ok(undefined)))) as never
  );
  const edit = s.services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-useScattering', value: true });
  await vi.waitFor(() => expect(s.engine.putResources).toHaveBeenCalled());

  s.tools.updateBrush({ size: 99 });
  flush();
  release();
  expect(await edit).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(s.tools.brush().engine?.id).toBe('abr');
  expect(s.tools.brush().size).toBe(99);
  expect(row(s, 'abr-scattering-useScattering')).toBe(true);
});

it('fails a dispatch with the reason a refused upload gives, and tells an overtaken edit from a published one', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  const events: unknown[] = [];
  s.services.operators.observe(({ outcome }) => events.push(outcome));
  s.engine.putResources.mockResolvedValueOnce(err(engineError('failed', 'The GPU refused the masks')) as never);
  const refused = { status: 'refused', code: 'failed', reason: 'The GPU refused the masks' };
  expect(
    await s.services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-useScattering', value: true })
  ).toMatchObject(refused);
  flush();
  expect(events).toMatchObject([refused]);
  expect(s.operatorErrors).toHaveBeenCalledWith(new Error('The GPU refused the masks'));
  expect(s.editor.editError()).toBe('The GPU refused the masks');
  expect(row(s, 'abr-scattering-useScattering')).toBe(false);
  expect(s.tools.brush().engine).toBeUndefined();

  // Two edits in one turn: the first is overtaken by the second, which is the brush.
  const first = s.services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-useScattering', value: true });
  const second = s.services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-scatter', value: 150 });
  expect(await first).toMatchObject({ status: 'noop', value: 'superseded' });
  expect(await second).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(s.tools.brush().engine?.id).toBe('abr');
  expect(row(s, 'abr-scattering-scatter')).toBe(150);
});

it('reads no brush document until something asks for the view', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  const documentText = vi.spyOn(s.tools, 'documentText');
  const editor = createRoot((dispose) => {
    disposers.push(dispose);
    return createBrushSettingsEditor({
      tools: s.tools,
      brush: s.tools.brush,
      library: s.library,
      engine: s.engine
    });
  });
  flush();
  expect(documentText).not.toHaveBeenCalled();
  expect(editor.view()?.photoshopPath).toBe(false);
  expect(documentText).toHaveBeenCalled();
});

it('lands the last of a round brush’s writes in one turn, even one back to the value the turn began with', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  await s.services.operators.dispatch('brush.setSetting', { id: 'flow', value: 35 });
  flush();
  expect(s.tools.brush().flow).toBeCloseTo(0.35);

  const raised = s.services.operators.dispatch('brush.setSetting', { id: 'flow', value: 45 });
  const lowered = s.services.operators.dispatch('brush.setSetting', { id: 'flow', value: 35 });
  expect(await raised).toMatchObject({ status: 'committed', value: 'published' });
  expect(await lowered).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(s.tools.brush().flow).toBeCloseTo(0.35);
  expect(row(s, 'flow')).toBeCloseTo(35);
});

it('keeps a size set during an edit’s upload when a later edit overtakes it', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  s.tools.updateBrush({ size: 32 });
  flush();
  let release!: () => void;
  s.engine.putResources.mockImplementationOnce(
    () => new Promise((resolve) => (release = () => resolve(ok(undefined)))) as never
  );
  const enable = s.services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-useScattering', value: true });
  await vi.waitFor(() => expect(s.engine.putResources).toHaveBeenCalled());
  s.tools.updateBrush({ size: 99 });
  flush();

  const scatter = s.services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-scatter', value: 150 });
  release();
  expect(await enable).toMatchObject({ status: 'noop', value: 'superseded' });
  expect(await scatter).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(s.tools.brush().engine?.id).toBe('abr');
  expect(s.tools.brush().size).toBe(99);
  expect(row(s, 'size')).toBe(99);
  expect(row(s, 'abr-scattering-scatter')).toBe(150);
});

it('drops an edit still uploading when its preset is left, so coming back shows the brush as it draws', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  let release!: () => void;
  s.engine.putResources.mockImplementationOnce(
    () => new Promise((resolve) => (release = () => resolve(ok(undefined)))) as never
  );
  const edit = s.services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-useScattering', value: true });
  await vi.waitFor(() => expect(s.engine.putResources).toHaveBeenCalled());
  s.tools.selectPreset('builtin:ribbon', 'brush');
  flush();
  release();
  expect(await edit).toMatchObject({ status: 'noop', value: 'superseded' });

  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  expect(s.tools.brush().engine).toBeUndefined();
  expect(row(s, 'abr-scattering-useScattering')).toBe(false);
});

it('reports an edit whose preset was left and chosen again before its upload failed as overtaken, with no alert', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  let refuse!: () => void;
  s.engine.putResources.mockImplementationOnce(
    () =>
      new Promise(
        (resolve) => (refuse = () => resolve(err(engineError('failed', 'The GPU refused the masks'))))
      ) as never
  );
  const edit = s.services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-useScattering', value: true });
  await vi.waitFor(() => expect(s.engine.putResources).toHaveBeenCalled());
  s.tools.selectPreset('builtin:ribbon', 'brush');
  flush();
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  refuse();
  expect(await edit).toMatchObject({ status: 'noop', value: 'superseded' });
  flush();
  expect(s.operatorErrors).not.toHaveBeenCalled();
  expect(s.editor.editError()).toBe('');
  expect(row(s, 'abr-scattering-useScattering')).toBe(false);
});

it('writes nothing for a value that rounds to the setting’s current one', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  await s.services.operators.dispatch('brush.setSetting', { id: 'flow', value: 45 });
  flush();
  expect(s.services.properties.prepareWrite('brush.setting[flow]', 45.1)).toEqual({
    status: 'noop',
    reason: 'The property is unchanged.'
  });
  expect(s.services.properties.prepareWrite('brush.setting[flow]', 46)).toMatchObject({ status: 'dispatch' });
});

it('describes a setting the same through its bound handle and without one in the turn its group is switched on', async () => {
  const s = open(crypto.randomUUID());
  await s.tools.loaded;
  s.tools.selectPreset('builtin:soft-round', 'brush');
  flush();
  const key = 'brush.setting[abr-scattering-scatter]';
  const handle = s.services.properties.bindBrushSetting(getBrushSetting('abr-scattering-scatter')!).property;
  const unbound = () => s.services.properties.describe({ keys: [key] })[0];
  expect(handle.describe()).toEqual(unbound());

  const enable = s.services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-useScattering', value: true });
  expect(handle.describe()).toEqual(unbound());
  // A write may still follow the one that switched the group on in the same turn.
  const scatter = s.services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-scatter', value: 150 });
  await enable;
  expect(await scatter).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(handle.describe()).toEqual(unbound());
  expect(unbound()).toMatchObject({ available: true, value: 150 });
});
