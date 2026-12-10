// @vitest-environment jsdom
import type { BrushAsset } from '@app-game/abr-brush/library';
import type { AbrBrushSettings } from '@app-game/abr-paint/engine';
import { initAbr, pixels, readLibrary } from '@app-game/abr-parser';
import type { Brush } from '@app-game/paint-core/brush';
import 'fake-indexeddb/auto';
import { err, ok, type Result } from 'neverthrow';
import { Blob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRoot, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { brushFieldPaths, createBrushSettingsEditor, createBrushTools, type BrushEdit } from '../../features/brush';
import { getBrushSetting } from '../../features/brush-editor';
import { createBrushLibrary, createBrushStorage, loadAbrConversion } from '../../features/brush-library';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  type PaintOperatorSession
} from '../../features/operators';
import { createPaintProperties } from '../../features/properties';
import { engineError, type PaintError } from '../../shared/errors';

const { convertAbr } = await loadAbrConversion();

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

const softRound = 'builtin:soft-round';
const ribbon = 'builtin:ribbon';

/**
 * A brush editing scope as the app has it: the tools, the editor, and its settings as properties and operators, over
 * the brush storage named `name`, which a scope opened later with the same name reloads.
 */
function open(name: string = crypto.randomUUID()) {
  return createRoot((dispose) => {
    disposers.push(dispose);
    const onError = vi.fn();
    const operatorErrors = vi.fn();
    const storage = createBrushStorage({ name, onError });
    const library = createBrushLibrary({ storage, onError });
    const tools = createBrushTools({ library, storage });
    const engine = {
      putResources: vi.fn<(resources: readonly unknown[]) => Promise<Result<void, PaintError>>>(async () =>
        ok(undefined)
      )
    };
    const editor = createBrushSettingsEditor({
      tools,
      brush: tools.brush,
      library,
      engine
    });
    const owners = { tools, brushSettings: editor } as unknown as PaintOperatorSession;
    const properties = createPaintProperties(owners, { state: () => ({ nodes: [] }) });
    const operators = createOperatorDispatcher(owners, createOperatorRegistry(createPaintOperators()), {
      onError: operatorErrors
    });
    return { name, storage, library, tools, editor, properties, operators, engine, operatorErrors, dispose };
  });
}

/**
 * The scope `s` closed, its last state stored, and opened again over the same storage, as a page reload does. `boot`,
 * if given, runs on the reopened scope before its stored state lands, as a user acting while the page loads.
 */
async function reload(s: Scope, boot?: (reopened: Scope) => void) {
  flush();
  await s.storage.idle();
  s.dispose();
  const reopened = open(s.name);
  boot?.(reopened);
  await reopened.tools.loaded;
  flush();
  return reopened;
}

type Scope = ReturnType<typeof open>;

/** Soft round chosen, with scattering switched on (the ABR renderer) unless `abr` is false. */
async function start(abr = true) {
  const s = open();
  await s.tools.loaded;
  s.tools.selectPreset(softRound, 'brush');
  flush();
  if (abr) {
    expect(await change(s, 'abr-scattering-useScattering', true)).toMatchObject({
      status: 'committed',
      value: 'published'
    });
    flush();
  }

  return s;
}

/** Writes brush setting `id` as the board, the studio's properties and MCP do: `brush.setSetting`. */
function change(s: Scope, id: string, value: number | boolean | string) {
  return s.operators.dispatch('brush.setSetting', { id, value });
}

/** The studio row `id` as the view shows it now. */
function row(s: Scope, id: string) {
  return getBrushSetting(id)!.read(s.editor.view()!);
}

/** Holds the next upload until the test settles it. */
function hold(s: Scope) {
  let settle!: (result: Result<void, PaintError>) => void;
  let started!: () => void;
  const reached = new Promise<void>((resolve) => (started = resolve));
  s.engine.putResources.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settle = resolve;
        started();
      })
  );
  return {
    started: reached,
    ok: () => settle(ok(undefined)),
    fail: () => settle(err(engineError('failed', 'The GPU refused the masks')))
  };
}

/** The ABR values the brush draws with. */
function drawn(s: Scope) {
  return (s.tools.brush().engine?.settings as AbrBrushSettings).values;
}

it('shows a flow still uploading and publishes it with a later edit of another setting', async () => {
  const s = await start();
  await change(s, 'flow', 35);
  flush();
  const upload = hold(s);
  const raised = change(s, 'flow', 45);
  await upload.started;
  flush();
  expect(row(s, 'flow')).toBeCloseTo(45);

  const scattered = change(s, 'abr-scattering-scatter', 150);
  upload.ok();
  expect(await raised).toMatchObject({ status: 'noop', value: 'superseded' });
  expect(await scattered).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(row(s, 'flow')).toBeCloseTo(45);
  expect(s.tools.brush().flow).toBeCloseTo(0.45);
  expect(drawn(s).scattering.scatter).toBe(150);
});

it('takes a flow set back to its published value while the raised one uploads', async () => {
  const s = await start();
  await change(s, 'flow', 35);
  flush();
  const upload = hold(s);
  const raised = change(s, 'flow', 45);
  await upload.started;
  flush();
  const prepared = s.properties.prepareWrite('brush.setting[flow]', 35);
  expect(prepared).toMatchObject({ status: 'dispatch' });

  const lowered = change(s, 'flow', 35);
  upload.ok();
  expect(await raised).toMatchObject({ status: 'noop', value: 'superseded' });
  expect(await lowered).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(s.tools.brush().flow).toBeCloseTo(0.35);
  expect(row(s, 'flow')).toBeCloseTo(35);
});

it('keeps a size the board sets while the studio’s size uploads', async () => {
  const s = await start();
  const upload = hold(s);
  const edit = s.editor.edit(getBrushSetting('size')!.write(s.editor.latest()!, 60 as never));
  await upload.started;
  s.tools.updateBrush({ size: 99 });
  flush();
  expect(row(s, 'size')).toBe(99);

  upload.ok();
  expect(await edit).toEqual({ status: 'published' });
  flush();
  expect(s.tools.brush().size).toBe(99);
  expect(row(s, 'size')).toBe(99);
});

it('keeps a catch-up the board switches while the studio’s smoothing uploads, and publishes the smoothing', async () => {
  const s = await start();
  const before = s.tools.brush().stroke;
  const upload = hold(s);
  const edit = change(s, 'smoothing', 6);
  await upload.started;
  s.tools.updateBrush({ stroke: { ...s.tools.currentBrush().stroke, catchUp: !before.catchUp } });
  flush();
  upload.ok();
  expect(await edit).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(s.tools.brush().stroke).toMatchObject({ catchUp: !before.catchUp, mode: 'stabilizer', stabilizer: 6 });
  expect(row(s, 'smoothing')).toBe(6);
});

it('reports an edit whose preset was left and chosen again in one turn as overtaken, whether its upload fails or succeeds', async () => {
  for (const settle of ['fail', 'ok'] as const) {
    const s = await start(false);
    const upload = hold(s);
    const edit = change(s, 'abr-scattering-useScattering', true);
    await upload.started;
    s.tools.selectPreset(ribbon, 'brush');
    s.tools.selectPreset(softRound, 'brush');
    flush();
    upload[settle]();
    expect(await edit, settle).toMatchObject({ status: 'noop', value: 'superseded' });
    flush();
    expect(s.operatorErrors, settle).not.toHaveBeenCalled();
    expect(s.editor.editError(), settle).toBe('');
    expect(s.tools.brush().engine, settle).toBeUndefined();
    expect(row(s, 'abr-scattering-useScattering'), settle).toBe(false);
  }
});

it('writes to the preset chosen in the same turn, not the one reactive reads still show', async () => {
  const s = await start(false);
  s.tools.selectPreset(ribbon, 'brush');
  expect(await change(s, 'flow', 41)).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(s.tools.preset()).toBe(ribbon);
  expect(s.tools.brush().engine?.id).toBe('ribbon');
  expect(s.tools.brush().flow).toBeCloseTo(0.41);
  expect(row(s, 'flow')).toBeCloseTo(41);
  s.tools.selectPreset(softRound, 'brush');
  flush();
  expect(s.tools.brush().flow).not.toBeCloseTo(0.41);
});

it('judges a write in the turn its group is switched on by the latest document, and describes it by the view', async () => {
  const s = await start(false);
  const key = 'brush.setting[abr-scattering-scatter]';
  const available = () => s.properties.describe({ keys: [key] })[0]!.available;
  const on = change(s, 'abr-scattering-useScattering', true);
  expect([available(), s.properties.prepareWrite(key, 150).status]).toEqual([false, 'dispatch']);
  await on;
  flush();
  const off = change(s, 'abr-scattering-useScattering', false);
  expect([available(), s.properties.prepareWrite(key, 150).status]).toEqual([true, 'refused']);
  await off;
});

it('fails a curve the ABR renderer cannot draw, keeping the brush and the document as they were', async () => {
  const s = await start();
  const before = { brush: s.tools.currentBrush(), text: s.editor.view()!.text };
  const document = JSON.parse(before.text);
  const binding = document.definition.dynamics.find((item: { target: string }) => item.target === '/size');
  binding.curve = [
    [0, 0],
    [0.5, 0.25],
    [1, 1]
  ];
  const curved = await s.editor.edit(JSON.stringify(document));
  expect(curved).toMatchObject({
    status: 'failed',
    message: expect.stringContaining('cannot apply document bindings')
  });
  flush();
  expect(s.editor.editError()).toBe(curved.status === 'failed' && curved.message);
  expect(s.tools.currentBrush()).toBe(before.brush);
  expect(s.editor.view()!.text).toBe(before.text);

  expect(await change(s, 'flow', 43)).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(s.editor.editError()).toBe('');
  expect(s.tools.brush().flow).toBeCloseTo(0.43);
});

it('keeps the document’s pressure bindings when a flow write overtakes a dual-brush edit', async () => {
  const s = await start();
  const initial = s.editor.view()!.document.definition.dynamics;
  expect(initial?.length).toBeGreaterThan(0);
  const upload = hold(s);
  const dual = change(s, 'abr-dualBrush-useDualBrush', true);
  await upload.started;
  const flowed = change(s, 'flow', 43);
  upload.ok();
  await Promise.all([dual, flowed]);
  flush();
  expect(s.editor.view()!.document.definition.dynamics).toEqual(initial);
});

it('keeps nested texture and dual-brush edits made while an upload is held', async () => {
  const s = await start(false);
  const root = resolve(import.meta.dirname, '../../../../..');
  const pattern = readLibrary(
    readFileSync(
      resolve(root, 'packages/abr-parser/tests/fixtures/researched/containers/patterns2-gray-alpha-opaque.abr')
    )
  ).resources[0]!;
  const asset: BrushAsset = {
    id: 'computed',
    name: 'Computed',
    source: { format: 'photoshop-abr/v1', bytes: new Uint8Array() },
    resources: [pattern],
    preset: {
      kind: 'brush',
      sourceId: 'one',
      tip: { kind: 'computed', diameter: pixels(30) },
      textureEnabled: true,
      texture: { kind: 'pattern', identifier: pattern.resource.id }
    }
  } as BrushAsset;
  const item = await convertAbr(asset);
  const saved = await s.library.importPreset({ ...item.preset, source: 'abr:pattern' }, item.resources);
  s.tools.selectPreset(saved.id, 'brush');
  flush();
  const upload = hold(s);
  const depth = change(s, 'abr-texture-depth', 32);
  await upload.started;
  const dual = change(s, 'abr-dualBrush-useDualBrush', true);
  const diameter = change(s, 'abr-dualBrush-diameter', 21);
  upload.ok();
  expect(await Promise.all([depth, dual, diameter])).toEqual([
    { status: 'noop', value: 'superseded', reason: expect.any(String), requestId: expect.any(String) },
    { status: 'noop', value: 'superseded', reason: expect.any(String), requestId: expect.any(String) },
    { status: 'committed', value: 'published', requestId: expect.any(String) }
  ]);
  flush();
  expect(drawn(s).texture.depth).toBe(32);
  expect(drawn(s).dualBrush.diameter).toBe(21);
  expect((s.tools.brush().engine?.settings as AbrBrushSettings).patternId).toBeDefined();
});

it('resolves and uploads only the last of a turn’s ABR writes, each echoed, and dispatches a burst quickly', async () => {
  const s = await start();
  const dispatch: number[] = [];
  for (let round = 0; round < 6; round++) {
    const uploads = s.engine.putResources.mock.calls.length;
    const begun = performance.now();
    const edits = Array.from({ length: 20 }, (_, move) => change(s, 'abr-scattering-scatter', 40 + move + round));
    dispatch.push(performance.now() - begun);
    expect(s.editor.latest()!.values.scattering.scatter).toBe(59 + round);
    const results = await Promise.all(edits);
    flush();
    expect(results.filter((result) => result.status === 'committed' && result.value === 'published')).toHaveLength(1);
    expect(s.engine.putResources.mock.calls.length - uploads).toBe(1);
    expect(row(s, 'abr-scattering-scatter')).toBe(59 + round);
  }

  // Twenty moves dispatch in about 30 ms on an M-series Mac, most of it the setting's own document patch; the bound
  // only catches a return to resolving every move.
  const median = dispatch.sort((a, b) => a - b)[3]!;
  expect(median).toBeLessThan(250);
});

it('keeps the drawn brush until an ABR edit publishes, and echoes the edit at once', async () => {
  const s = await start();
  const before = s.tools.brush().flow;
  const upload = hold(s);
  const edit = change(s, 'flow', 43);
  expect(s.tools.currentBrush().flow).toBe(before);
  expect(getBrushSetting('flow')!.read(s.editor.latest()!)).toBeCloseTo(43);
  await upload.started;
  expect(s.tools.currentBrush().flow).toBe(before);

  upload.ok();
  expect(await edit).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(s.tools.brush().flow).toBeCloseTo(0.43);
});

it('publishes a size the board sets back to the published one while the studio’s size uploads', async () => {
  const s = await start();
  const size = s.tools.currentBrush().size;
  const upload = hold(s);
  const edit = s.editor.edit(getBrushSetting('size')!.write(s.editor.latest()!, (size + 30) as never));
  await upload.started;
  flush();
  expect(row(s, 'size')).toBe(size + 30);
  expect(await s.operators.dispatch('brush.setSize', { size })).toMatchObject({ status: 'committed' });
  expect(s.editor.latest()!.brush.size).toBe(size);
  // The brush keeps its values, so only the ledger tells the view the board's write is the size's latest.
  flush();
  expect(row(s, 'size')).toBe(size);

  upload.ok();
  expect(await edit).toEqual({ status: 'published' });
  flush();
  expect(s.tools.currentBrush().size).toBe(size);
  expect(row(s, 'size')).toBe(size);
});

it('keeps a newer published edit when an older upload is refused afterwards', async () => {
  const s = await start();
  const upload = hold(s);
  const older = change(s, 'abr-scattering-scatter', 130);
  await upload.started;
  expect(await change(s, 'abr-scattering-scatter', 160)).toMatchObject({ status: 'committed', value: 'published' });

  upload.fail();
  expect(await older).toMatchObject({ status: 'noop', value: 'superseded' });
  flush();
  expect(row(s, 'abr-scattering-scatter')).toBe(160);
  expect(drawn(s).scattering.scatter).toBe(160);
  expect(s.operatorErrors).not.toHaveBeenCalled();
});

it('drops only the fields a failed edit wrote, and publishes those of the edit it overtook without them', async () => {
  const s = await start();
  const scatter = drawn(s).scattering.scatter;
  const first = hold(s);
  const flowed = change(s, 'flow', 43);
  await first.started;
  const last = hold(s);
  const scattered = change(s, 'abr-scattering-scatter', 160);
  await last.started;

  last.fail();
  expect(await scattered).toMatchObject({ status: 'refused', code: 'failed' });
  first.ok();
  expect(await flowed).toMatchObject({ status: 'noop', value: 'superseded' });
  // The flow the scatter carried is resolved and uploaded again on its own.
  await vi.waitFor(() => expect(s.tools.currentBrush().flow).toBeCloseTo(0.43));
  flush();
  expect(s.engine.putResources).toHaveBeenCalledTimes(4);
  expect(s.operatorErrors).toHaveBeenCalledTimes(1);
  expect(drawn(s).scattering.scatter).toBe(scatter);
  expect([row(s, 'flow'), row(s, 'abr-scattering-scatter')]).toEqual([43, scatter]);
  expect(s.editor.editError()).toBe('The GPU refused the masks');
});

it('merges a page reloaded while the user changes the brush field by field, and rejects a stale upload', async () => {
  const s = await start();
  expect(await change(s, 'flow', 43)).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  const published = { opacity: s.tools.currentBrush().opacity, scatter: drawn(s).scattering.scatter };
  const reopened = await reload(s, (booting) => booting.tools.updateBrush({ size: 77 }));
  expect(reopened.tools.brush()).toMatchObject({ size: 77, flow: 0.43, opacity: published.opacity });
  expect(drawn(reopened).scattering.scatter).toBe(published.scatter);

  // An upload that lands after the board wrote its field publishes the rest of the edit only.
  const upload = hold(reopened);
  const edit = reopened.editor.edit(getBrushSetting('size')!.write(reopened.editor.latest()!, 61 as never));
  const scattered = change(reopened, 'abr-scattering-scatter', 140);
  await upload.started;
  reopened.tools.updateBrush({ size: 90 });
  upload.ok();
  expect(await edit).toEqual({ status: 'superseded' });
  expect(await scattered).toMatchObject({ status: 'committed', value: 'published' });
  flush();
  expect(reopened.tools.brush().size).toBe(90);
  expect(drawn(reopened).scattering.scatter).toBe(140);
});

it('reports an edit of a preset reset while it uploads as overtaken, keeping the reset brush', async () => {
  const s = await start();
  const upload = hold(s);
  const edit = change(s, 'abr-scattering-scatter', 150);
  await upload.started;
  s.tools.resetPreset(softRound);
  flush();
  expect(s.tools.currentBrush().engine).toBeUndefined();

  upload.ok();
  expect(await edit).toMatchObject({ status: 'noop', value: 'superseded' });
  flush();
  expect(s.tools.currentBrush().engine).toBeUndefined();
  expect(row(s, 'abr-scattering-useScattering')).toBe(false);
});

it('cancels nothing on a preset chosen in the same turn as Cancel', async () => {
  const s = await start();
  const checkpoint = s.editor.checkpoint();
  s.tools.selectPreset(ribbon, 'brush');
  s.editor.revert(checkpoint);
  flush();
  expect(s.tools.preset()).toBe(ribbon);
  expect(s.tools.currentBrush().engine?.id).toBe('ribbon');
});

it('saves no copy and restores nothing when the preset is reset while Save As waits for the edit', async () => {
  const s = await start();
  const checkpoint = s.editor.checkpoint();
  const count = s.library.presets().length;
  const upload = hold(s);
  const edit = change(s, 'abr-scattering-scatter', 150);
  await upload.started;
  const saved = s.editor.saveAs('Soft round 2', checkpoint);
  s.tools.resetPreset(softRound);
  flush();
  const reset = s.tools.currentBrush();

  upload.ok();
  expect(await edit).toMatchObject({ status: 'noop', value: 'superseded' });
  expect(await saved).toBe(false);
  flush();
  expect(s.library.presets()).toHaveLength(count);
  expect(s.tools.preset()).toBe(softRound);
  expect(s.tools.documentEdit(softRound)).toBeUndefined();
  expect(s.tools.currentBrush()).toBe(reset);
  expect(s.editor.editError()).toBe('');
});

it('saves no copy when another preset is chosen in the turn Save As is asked', async () => {
  const s = await start();
  const checkpoint = s.editor.checkpoint();
  const count = s.library.presets().length;
  const edited = s.tools.documentEdit(softRound);
  const saved = s.editor.saveAs('Soft round 2', checkpoint);
  s.tools.selectPreset(ribbon, 'brush');
  s.tools.selectPreset(softRound, 'brush');
  expect(await saved).toBe(false);
  flush();
  expect(s.library.presets()).toHaveLength(count);
  expect(s.tools.preset()).toBe(softRound);
  expect(s.tools.documentEdit(softRound)).toBe(edited);
});

it('reopens an ABR edit of a round preset with the brush as last published', async () => {
  const s = await start(false);
  await s.storage.idle();
  const round = (await s.storage.readState()) as { slots: { brush: { nativeDocument: string } } };
  expect(round.slots.brush.nativeDocument).toEqual(expect.any(String));
  expect(await change(s, 'abr-scattering-useScattering', true)).toMatchObject({
    status: 'committed',
    value: 'published'
  });
  expect(await change(s, 'flow', 43)).toMatchObject({ status: 'committed', value: 'published' });
  const upload = hold(s);
  const sized = s.editor.edit(getBrushSetting('size')!.write(s.editor.latest()!, 60 as never));
  await upload.started;
  s.tools.updateBrush({ size: 99 });
  upload.ok();
  expect(await sized).toEqual({ status: 'published' });
  flush();
  expect(s.tools.brush().size).toBe(99);
  // The slot no longer stores the round document it had before the edit.
  await s.storage.idle();
  const edited = (await s.storage.readState()) as typeof round;
  expect(edited.slots.brush.nativeDocument).toBeUndefined();

  let reopened = await reload(s);
  expect(reopened.tools.brush()).toMatchObject({ size: 99, flow: 0.43 });
  expect([row(reopened, 'size'), row(reopened, 'flow'), row(reopened, 'abr-scattering-useScattering')]).toEqual([
    99,
    43,
    true
  ]);

  // A size the board sets after the edit published wins over the document the edit left.
  reopened.tools.updateBrush({ size: 120 });
  reopened = await reload(reopened);
  expect(reopened.tools.brush()).toMatchObject({ size: 120, flow: 0.43, engine: { id: 'abr' } });
  expect(row(reopened, 'size')).toBe(120);

  // A state stored before the slot dropped its round document reopens the same.
  const stored = (await reopened.storage.readState()) as typeof round;
  stored.slots.brush.nativeDocument = round.slots.brush.nativeDocument;
  reopened.storage.writeState(stored);
  reopened = await reload(reopened);
  expect(reopened.tools.brush()).toMatchObject({ size: 120, flow: 0.43, engine: { id: 'abr' } });
});

it('lists the same brush fields the model writes out', () => {
  expect([...brushFieldPaths].sort()).toEqual([...modelFields].sort());
});

/**
 * Paint's brush fields as the model writes them out, independently of the editor's own list (`brushFieldPaths`), and
 * read and written as plain properties of the brush and its stroke.
 */
const modelFields = [
  'size',
  'opacity',
  'flow',
  'hardness',
  'spacing',
  'pressureSize',
  'pressureFlow',
  'mixing',
  'stroke.mode',
  'stroke.normal',
  'stroke.smooth',
  'stroke.stabilizer',
  'stroke.catchUp'
] as const;

type ModelField = (typeof modelFields)[number];

/** The fields the board sets explicitly: written even when they keep their value. The stroke is set whole. */
const scalarFields = modelFields.filter((field) => !field.startsWith('stroke.'));

function read(brush: Brush, field: ModelField): unknown {
  const [owner, member] = field.split('.');
  return member === undefined
    ? (brush as unknown as Record<string, unknown>)[owner!]
    : (brush.stroke as unknown as Record<string, unknown>)[member];
}

function put(brush: Brush, field: ModelField, value: unknown) {
  const [owner, member] = field.split('.');
  if (member === undefined) {
    (brush as unknown as Record<string, unknown>)[owner!] = value;
  } else {
    brush.stroke = { ...brush.stroke, [member]: value };
  }
}

function differing(before: Brush, after: Brush) {
  return modelFields.filter((field) => read(before, field) !== read(after, field));
}

/** The scatter of the ABR document `brush` draws, `undefined` for a brush the round or ribbon renderer draws. */
function scatterOf(brush: Brush) {
  return brush.engine?.id === 'abr' ? (brush.engine.settings as AbrBrushSettings).values.scattering.scatter : undefined;
}

/**
 * The reference the editor is checked against, written independently of it: a plain last-writer-wins map. Every write,
 * the board's or an edit's, takes the next stamp; a field's latest write is the one with its highest stamp. Paint's
 * fields are plain values and the ABR scatter one more field (`scatter`) only edits write. The pending edits of a
 * selection are one map from field to the value, stamp and edit of its write; the latest edit publishes each pending
 * field still its field's latest write. A failed edit takes away the pending fields it wrote itself; the rest are
 * published again by a retry of their own, which owns them all. A selection is a preset and a generation, which every
 * choice of a preset, reset and reload starts anew.
 */
function createReference(brush: Brush) {
  let stamp = 0;
  /** The stamp of each field's latest write, by preset. */
  const latest = new Map<string, Map<ReferenceField, number>>();
  const reference = {
    preset: softRound,
    generation: 0,
    brush: structuredClone(brush),
    accepted: scatterOf(brush),
    pending: undefined as
      { generation: number; fields: Map<ReferenceField, PendingWrite>; latest: ReferenceEdit } | undefined,
    checkpoint: undefined as { generation: number; brush: Brush; accepted: number | undefined } | undefined,
    /** Publishes in which a later write took a pending field: the edit's late result was rejected for it. */
    rejected: 0,
    /** Whether `write` is still its field's latest write. */
    holds(field: ReferenceField, write: PendingWrite) {
      return latest.get(this.preset)?.get(field) === write.stamp;
    },
    /** Takes the next stamp for a write of `fields`. */
    write(fields: readonly ReferenceField[]) {
      stamp++;
      const preset = latest.get(this.preset) ?? new Map<ReferenceField, number>();
      latest.set(this.preset, preset);
      for (const field of fields) {
        preset.set(field, stamp);
      }

      return stamp;
    },
    /** What the studio should show: the brush with the pending fields that are still their field's latest write. */
    echo() {
      const shown = structuredClone(this.brush);
      let scatter = this.accepted;
      for (const [field, write] of this.current()?.fields ?? []) {
        if (!this.holds(field, write)) {
          continue;
        }

        if (field === 'scatter') {
          scatter = write.value as number;
        } else {
          put(shown, field, write.value);
        }
      }

      return { brush: shown, scatter };
    },
    current() {
      return this.pending?.generation === this.generation ? this.pending : undefined;
    },
    /** A write by the board: the fields it changes, and the scalar fields it names, are written now. */
    board(patch: Partial<Brush>) {
      const after = { ...this.brush, ...structuredClone(patch) };
      const named = scalarFields.filter((field) => field in patch);
      this.write([...new Set([...differing(this.brush, after), ...named])]);
      this.brush = after;
    },
    /** An edit setting the echo's field to `value` (`scatter` the ABR group's). */
    edit(field: EditedField, value: number, edit: ReferenceEdit) {
      const before = this.echo();
      const after = structuredClone(before.brush);
      if (field === 'flow') {
        after.flow = value / 100;
      } else if (field === 'size') {
        after.size = value;
      } else if (field === 'smoothing') {
        after.stroke = { ...after.stroke, ...smoothing(after.stroke, value) };
      }

      const written: ReferenceField[] = field === 'scatter' ? ['scatter'] : differing(before.brush, after);
      const at = this.write(written);
      const fields = new Map(this.current()?.fields);
      for (const name of written) {
        fields.set(name, { value: name === 'scatter' ? value : read(after, name), stamp: at, edit });
      }

      this.pending = { generation: this.generation, fields, latest: edit };
    },
    /** Publishes the current pending edits: last writer wins per field. */
    publish() {
      const pending = this.current()!;
      const after = structuredClone(this.brush);
      let scatter = this.accepted;
      for (const [field, write] of pending.fields) {
        if (!this.holds(field, write)) {
          this.rejected++;
        } else if (field === 'scatter') {
          scatter = write.value as number;
        } else {
          put(after, field, write.value);
        }
      }

      this.brush = after;
      this.accepted = scatter;
      this.pending = undefined;
    },
    /**
     * The current edit failed: the pending fields it wrote are dropped. Returns the retry that publishes the rest, which
     * owns every field left, or `undefined` when none is left.
     */
    fail(): ReferenceEdit | undefined {
      const pending = this.current()!;
      const rest = [...pending.fields].filter(([, write]) => write.edit !== pending.latest);
      if (!rest.length) {
        this.pending = undefined;
        return undefined;
      }

      const retry: ReferenceEdit = { label: `retry of ${pending.latest.label}`, retry: true };
      this.pending = {
        generation: this.generation,
        fields: new Map(rest.map(([field, write]) => [field, { ...write, edit: retry }])),
        latest: retry
      };
      return retry;
    },
    /**
     * A new selection of `preset` with `brush`, the tools' business: another preset chosen, the preset reset, or the
     * page reloaded (`forget`, which starts every field's history anew). Pending edits of the selection before never
     * publish.
     */
    select(preset: string, brush: Brush, forget = false) {
      this.preset = preset;
      this.generation++;
      this.brush = structuredClone(brush);
      this.accepted = scatterOf(brush);
      if (forget) {
        latest.clear();
      }
    },
    /**
     * The page reloaded while the board wrote `patch` on the default brush: the stored brush comes back with the fields
     * the board wrote in the meantime, when the stored preset is the default one, and as stored otherwise.
     */
    reload(patch: Partial<Brush>) {
      const brush = structuredClone(this.brush);
      if (this.preset === softRound) {
        Object.assign(brush, structuredClone(patch));
      }

      const accepted = this.accepted;
      this.select(this.preset, brush, true);
      this.accepted = accepted;
    },
    /** What Cancel returns to, taken as the studio takes it: whenever the selection changes. */
    keep() {
      if (this.checkpoint?.generation !== this.generation) {
        this.checkpoint = { generation: this.generation, brush: structuredClone(this.brush), accepted: this.accepted };
        return true;
      }

      return false;
    },
    /** Cancel: the checkpoint's brush and document, while its selection is still the current one. */
    revert() {
      const checkpoint = this.checkpoint;
      if (checkpoint?.generation !== this.generation) {
        return;
      }

      this.pending = undefined;
      this.board(structuredClone(checkpoint.brush));
      this.accepted = checkpoint.accepted;
    }
  };
  return reference;
}

/** A field of the reference: one of Paint's, or the ABR scatter. */
type ReferenceField = ModelField | 'scatter';

/** A pending write of the reference: the value, the stamp of the write, and the edit that made it. */
type PendingWrite = { value: unknown; stamp: number; edit: ReferenceEdit };

type EditedField = 'flow' | 'size' | 'smoothing' | 'scatter';

/**
 * One edit in the reference run: how it should end, once known, and how it did. A retry, which the editor makes after
 * a failed edit, ends without anyone to tell.
 */
type ReferenceEdit = {
  label: string;
  retry?: boolean;
  expected?: BrushEdit['status'];
  uploading?: boolean;
  actual?: BrushEdit['status'];
};

/** The stroke's members a Smoothing level sets. */
function smoothing(stroke: Brush['stroke'], level: number): Partial<Brush['stroke']> {
  return level === 0 ? { mode: 'studio' } : { mode: 'stabilizer', stabilizer: level };
}

/** The smoothing level a stroke reads as, `undefined` for a Leonardo mode the model does not write. */
function levelOf(stroke: Brush['stroke']) {
  return stroke.mode === 'stabilizer' ? stroke.stabilizer : stroke.mode === 'studio' ? 0 : undefined;
}

/** A small seeded generator: the same seed gives the same run. */
function generator(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!
  };
}

const runs = 60;
const turnsPerRun = 9;

it(`matches a reference of last writer wins per field over ${runs} seeded runs of random interleavings`, async () => {
  const stats: Record<string, number> = {
    runs: 0,
    turns: 0,
    editorWrites: 0,
    boardWrites: 0,
    sameSizes: 0,
    selections: 0,
    pairedEdits: 0,
    switchReturns: 0,
    resets: 0,
    reverts: 0,
    reloads: 0,
    bootWrites: 0,
    settles: 0,
    retries: 0,
    rejectedEchoes: 0
  };
  const outcomes: Record<string, number> = { published: 0, superseded: 0, failed: 0 };
  for (let seed = 1; seed <= runs; seed++) {
    const random = generator(seed);
    let s = await start();
    const uploads: { settle: (result: Result<void, PaintError>) => void; edit: ReferenceEdit; done?: boolean }[] = [];
    const waiting: ReferenceEdit[] = [];
    let expectedUploads = 0;
    /** Uploads go to the model's queue, each taken by the edit the model expects to upload next. */
    const queue = (scope: Scope) =>
      scope.engine.putResources.mockImplementation(
        () =>
          new Promise((settle) => {
            const edit = waiting.shift();
            expect(edit, `seed ${seed}: an upload no edit should make`).toBeDefined();
            uploads.push({ settle, edit: edit! });
          })
      );
    queue(s);
    const reference = createReference(s.tools.currentBrush());
    let checkpoint = s.editor.checkpoint();
    reference.keep();
    const edits: ReferenceEdit[] = [];
    let failures = 0;
    let operatorErrors = 0;
    const trace: string[] = [];
    stats.runs!++;

    // The last turn drains: every upload still held succeeds, so every edit's outcome is checked.
    for (let turn = 0; turn <= turnsPerRun; turn++) {
      const drain = turn === turnsPerRun;
      stats.turns!++;
      if (!drain && turn > 0 && random.next() < 0.1) {
        // A reload: the edits still uploading never publish; the brush comes back as last published, merged field by
        // field with what the board writes while the page loads.
        for (const upload of uploads.filter((item) => !item.done)) {
          upload.edit.uploading = false;
          upload.edit.expected = 'superseded';
        }

        operatorErrors += s.operatorErrors.mock.calls.length;
        const boot: Partial<Brush> =
          random.next() < 0.5
            ? {}
            : random.next() < 0.5
              ? { size: random.int(5, 200) }
              : { opacity: random.int(1, 20) / 20 };
        s = await reload(s, (booting) => {
          if (Object.keys(boot).length) {
            booting.tools.updateBrush(boot);
          }
        });
        for (const upload of uploads.filter((item) => !item.done)) {
          upload.done = true;
          upload.settle(ok(undefined));
        }

        await settled(() => edits.every((edit) => edit.uploading || edit.actual !== undefined));
        queue(s);
        trace.push(`reload, the board writing ${JSON.stringify(boot)} meanwhile`);
        stats.reloads!++;
        stats.bootWrites! += Object.keys(boot).length;
        reference.reload(boot);
        checkFields(`seed ${seed}, turn ${turn}, after reload:\n${trace.join('\n')}`);
        // The studio of the reloaded page takes its own checkpoint.
        reference.keep();
        checkpoint = s.editor.checkpoint();
      }

      const madeThisTurn: ReferenceEdit[] = [];
      const settledThisTurn: { edit: ReferenceEdit; ok: boolean }[] = [];
      const steps = drain ? uploads.filter((upload) => !upload.done).length : random.int(1, 3);
      for (let op = steps; op > 0; op--) {
        const roll = drain ? 0 : random.next();
        const open = uploads.filter((upload) => !upload.done);
        if (roll < 0.22 && open.length) {
          const upload = drain ? open[0]! : random.pick(open);
          const succeeded = drain || random.next() < 0.55;
          upload.done = true;
          upload.settle(succeeded ? ok(undefined) : err(engineError('failed', 'refused')));
          settledThisTurn.push({ edit: upload.edit, ok: succeeded });
          trace.push(`settle ${upload.edit.label} ${succeeded ? 'ok' : 'fail'}`);
          stats.settles!++;
        } else if (roll < 0.55) {
          // An edit of one field, or, on an ABR brush, of one of Paint's fields and then the scatter in one action, so
          // the scatter's edit carries the other one's field and its failure leaves that field to a retry.
          const paired = reference.echo().scatter !== undefined && random.next() < 0.35;
          const fields: EditedField[] = paired
            ? [random.pick<EditedField>(['flow', 'size', 'smoothing']), 'scatter']
            : [
                random.pick<EditedField>(
                  reference.echo().scatter !== undefined
                    ? ['flow', 'size', 'smoothing', 'scatter']
                    : ['flow', 'size', 'smoothing']
                )
              ];
          stats.pairedEdits! += paired ? 1 : 0;
          for (const field of fields) {
            const echo = reference.echo();
            const abr = echo.scatter !== undefined;
            const current =
              field === 'flow'
                ? Math.round(echo.brush.flow * 100)
                : field === 'size'
                  ? echo.brush.size
                  : field === 'smoothing'
                    ? levelOf(echo.brush.stroke)
                    : echo.scatter;
            if (current === undefined) {
              continue;
            }

            const range = { flow: [5, 95], size: [5, 200], smoothing: [0, 22], scatter: [0, 300] }[field];
            let value = random.int(range[0]!, range[1]!);
            value = value === current ? (value === range[0] ? value + 1 : value - 1) : value;
            const edit: ReferenceEdit = { label: `#${edits.length} ${field} ${value}` };
            edits.push(edit);
            trace.push(`edit ${edit.label} on ${reference.preset}`);
            stats.editorWrites!++;
            const result =
              field === 'size'
                ? s.editor
                    .edit(getBrushSetting('size')!.write(s.editor.latest()!, value as never))
                    .then((edited) => edited.status)
                : Promise.resolve(change(s, field === 'scatter' ? 'abr-scattering-scatter' : field, value)).then(
                    (dispatched) =>
                      dispatched.value === 'published' || dispatched.value === 'superseded'
                        ? dispatched.value
                        : dispatched.status === 'refused'
                          ? dispatched.code
                          : dispatched.status
                  );
            void result.then((status) => {
              edit.actual = status as BrushEdit['status'];
              if (status === 'failed' && field !== 'size') {
                failures++;
              }
            });
            reference.edit(field, value, edit);
            if (abr) {
              madeThisTurn.push(edit);
            } else {
              // Round and ribbon documents publish at once.
              reference.publish();
              edit.expected = 'published';
            }
          }
        } else if (roll < 0.72) {
          const brush = s.tools.currentBrush();
          const kind = random.pick(['size', 'opacity', 'catchUp', 'smoothing'] as const);
          const patch: Partial<Brush> =
            kind === 'size'
              ? { size: brush.size === 77 ? 78 : random.int(5, 200) }
              : kind === 'opacity'
                ? { opacity: random.int(1, 20) / 20 }
                : kind === 'catchUp'
                  ? { stroke: { ...brush.stroke, catchUp: !brush.stroke.catchUp } }
                  : { stroke: { ...brush.stroke, ...smoothing(brush.stroke, random.int(0, 22)) } };
          trace.push(`board ${JSON.stringify(patch)}`);
          stats.boardWrites!++;
          s.tools.updateBrush(patch);
          reference.board(patch);
        } else if (roll < 0.77) {
          // The board sets the size the brush has: an explicit write all the same.
          const size = reference.brush.size;
          trace.push(`board setSize ${size}`);
          stats.sameSizes!++;
          const dispatched = s.operators.dispatch('brush.setSize', { size });
          expect(s.tools.currentBrush().size).toBe(size);
          void Promise.resolve(dispatched).then((outcome) => expect(outcome).toMatchObject({ status: 'committed' }));
          reference.board({ size });
        } else if (roll < 0.84) {
          const next = reference.preset === softRound ? ribbon : softRound;
          trace.push(`select ${next}`);
          stats.selections!++;
          s.tools.selectPreset(next, 'brush');
          reference.select(next, s.tools.currentBrush());
        } else if (roll < 0.87) {
          // Another preset and back within one action: a new selection of the same preset all the same.
          const other = reference.preset === softRound ? ribbon : softRound;
          trace.push(`select ${other} and back`);
          stats.switchReturns!++;
          s.tools.selectPreset(other, 'brush');
          reference.select(other, s.tools.currentBrush());
          s.tools.selectPreset(reference.preset === softRound ? ribbon : softRound, 'brush');
          reference.select(other === softRound ? ribbon : softRound, s.tools.currentBrush());
        } else if (roll < 0.92) {
          trace.push(`reset ${reference.preset}`);
          stats.resets!++;
          s.tools.resetPreset(reference.preset);
          reference.select(reference.preset, s.tools.currentBrush());
        } else {
          trace.push('cancel');
          stats.reverts!++;
          s.editor.revert(checkpoint);
          reference.revert();
        }

        // What the studio shows after every action: `latest` at once, and on odd seeds the view after a flush, which
        // the even seeds leave out so the rest of the turn still runs over reactive reads from before it.
        const context = `seed ${seed}, turn ${turn}, after the action:\n${trace.join('\n')}`;
        checkShown(s.editor.latest()!, `${context}\nlatest`);
        if (seed % 2) {
          flush();
          checkShown(s.editor.view()!, `${context}\nview`);
        }
      }

      // After the turn: its ABR edits but the current one are overtaken, the current one uploads, and the uploads
      // settled in it publish, fail, or are overtaken.
      const pending = reference.current();
      for (const edit of madeThisTurn) {
        if (pending?.latest === edit) {
          edit.uploading = true;
          waiting.push(edit);
          expectedUploads++;
        } else {
          edit.expected = 'superseded';
        }
      }

      for (const { edit, ok: succeeded } of settledThisTurn) {
        edit.uploading = false;
        if (reference.current()?.latest !== edit) {
          edit.expected = 'superseded';
        } else if (succeeded) {
          edit.expected = 'published';
          reference.publish();
        } else {
          edit.expected = 'failed';
          const retry = reference.fail();
          if (retry) {
            // The fields of the edits the failed one overtook are resolved and uploaded again on their own.
            trace.push(retry.label);
            stats.retries!++;
            retry.uploading = true;
            waiting.push(retry);
            expectedUploads++;
          }
        }
      }

      await settled(
        () => uploads.length === expectedUploads && edits.every((edit) => edit.uploading || edit.actual !== undefined)
      );
      flush();
      const context = `seed ${seed}, turn ${turn}:\n${trace.join('\n')}`;
      expect(uploads.length, context).toBe(expectedUploads);
      for (const edit of edits) {
        expect([edit.label, edit.uploading ? undefined : edit.actual], context).toEqual([
          edit.label,
          edit.uploading ? undefined : edit.expected
        ]);
      }

      checkFields(context);
      if (reference.keep()) {
        checkpoint = s.editor.checkpoint();
      }
    }

    // The drain left no edit unchecked.
    expect(
      edits.filter((edit) => edit.uploading || edit.actual === undefined).map((edit) => edit.label),
      trace.join('\n')
    ).toEqual([]);
    for (const edit of edits) {
      outcomes[edit.actual!]!++;
    }

    stats.rejectedEchoes! += reference.rejected;

    const failedDispatches = edits.filter((edit) => edit.actual === 'failed' && !edit.label.includes(' size ')).length;
    expect(failures).toBe(failedDispatches);
    expect(operatorErrors + s.operatorErrors.mock.calls.length).toBe(failedDispatches);

    /** The brush, the view and the drawn and shown documents against the reference, field by field. */
    function checkFields(context: string) {
      const brush = s.tools.brush();
      for (const field of modelFields) {
        const want = read(reference.brush, field);
        if (typeof want === 'number') {
          expect(read(brush, field) as number, `${context}\nbrush ${field}`).toBeCloseTo(want, 9);
        } else {
          expect(read(brush, field), `${context}\nbrush ${field}`).toEqual(want);
        }
      }

      checkShown(s.editor.view()!, `${context}\nview`);
      expect(scatterOf(brush), `${context}\ndrawn scatter`).toBe(reference.accepted);
      if (reference.preset === ribbon) {
        expect(brush.engine?.id, context).toBe('ribbon');
      }
    }

    /** A document as the studio shows it, `view` or `latest`, against the reference's echo, field by field. */
    function checkShown(view: NonNullable<ReturnType<Scope['editor']['view']>>, context: string) {
      const echo = reference.echo();
      for (const field of modelFields) {
        const shown = read(echo.brush, field);
        if (typeof shown === 'number') {
          expect(read(view.brush, field) as number, `${context} ${field}`).toBeCloseTo(shown, 9);
        } else {
          expect(read(view.brush, field), `${context} ${field}`).toEqual(shown);
        }
      }

      if (echo.scatter !== undefined) {
        expect(view.values.scattering.scatter, `${context} scatter`).toBe(echo.scatter);
      }
    }
  }

  // Every kind of step occurred and every outcome: editor and board writes, sizes set to their own value, preset
  // changes, a preset left and chosen again in one action, resets, cancels, reloads with and without board writes while
  // loading, settled uploads, retries after a failed edit, and late results a later write overtook.
  const counts = { ...stats, ...outcomes };
  expect(
    Object.values(counts).every((count) => count > 0),
    JSON.stringify(counts)
  ).toBe(true);
}, 180_000);

/** Waits, a macrotask at a time and at most 200, until `done`. */
async function settled(done: () => boolean) {
  for (let wait = 0; wait < 200 && !done(); wait++) {
    await new Promise((next) => setTimeout(next, 0));
  }
}
