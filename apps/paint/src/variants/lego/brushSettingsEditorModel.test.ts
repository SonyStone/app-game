// @vitest-environment jsdom
import type { BrushAsset } from '@app-game/abr-brush/library';
import type { AbrBrushSettings } from '@app-game/abr-paint/engine';
import { initAbr, pixels, readLibrary } from '@app-game/abr-parser';
import { defaultBrush, type Brush } from '@app-game/paint-core/brush';
import 'fake-indexeddb/auto';
import { err, ok, type Result } from 'neverthrow';
import { Blob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRoot, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { brushFieldPaths, createBrushSettingsEditor, createBrushTools, type BrushEdit } from '../../features/brush';
import { brushView, getBrushSetting } from '../../features/brush-editor';
import {
  createBrushLibrary,
  createBrushStorage,
  loadAbrConversion,
  roundDocumentText
} from '../../features/brush-library';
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

it('keeps a stored document edit, field by field, when the studio edits the brush while the page loads', async () => {
  const s = await start();
  expect(await change(s, 'abr-scattering-scatter', 160)).toMatchObject({ value: 'published' });
  const reopened = await reload(s, (booting) => void change(booting, 'flow', 20));
  expect(drawn(reopened).scattering.scatter).toBe(160);
  expect(reopened.tools.brush().flow).toBeCloseTo(0.2);
});

it('merges a preset no tool uses field by field with what the board wrote to it while the page loaded', async () => {
  const s = await start(false);
  await change(s, 'flow', 17);
  s.tools.selectPreset(ribbon, 'brush');
  const reopened = await reload(s, (booting) => booting.tools.updateBrush({ opacity: 0.27 }));
  expect(reopened.tools.preset()).toBe(ribbon);
  reopened.tools.selectPreset(softRound, 'brush');
  flush();
  expect(reopened.tools.brush()).toMatchObject({ opacity: 0.27, flow: 0.17 });
});

it('keeps the commands made while the page loads, the values they keep included', async () => {
  const s = await start(false);
  await change(s, 'flow', 17);
  s.tools.chooseTool('eraser');
  s.tools.updateBrush({ size: 81 });
  let reopened = await reload(s, (booting) => booting.tools.selectPreset(softRound, 'brush'));
  expect(reopened.tools.tool()).toBe('brush');
  expect(reopened.tools.eraser().size).toBe(81);

  reopened = await reload(reopened, (booting) => {
    booting.tools.resetPreset(softRound);
    booting.tools.chooseTool('eraser');
    booting.tools.updateBrush({ size: 53 });
  });
  expect(reopened.tools.brush().flow).toBe(reopened.library.find(softRound)!.settings.flow);
  expect(reopened.tools.eraser().size).toBe(53);
});

it('lets a document accepted whole overtake the fields it changes in a held edit, and publishes the others', async () => {
  const s = await start();
  const upload = hold(s);
  const flowed = change(s, 'flow', 43);
  const scattered = change(s, 'abr-scattering-scatter', 120);
  await upload.started;
  (await prepareAccept(s, 180))();
  flush();
  expect([row(s, 'flow'), row(s, 'abr-scattering-scatter')]).toEqual([43, 180]);

  upload.ok();
  expect(await flowed).toMatchObject({ value: 'superseded' });
  expect(await scattered).toMatchObject({ value: 'published' });
  flush();
  expect(drawn(s).scattering.scatter).toBe(180);
  expect(s.tools.brush().flow).toBeCloseTo(0.43);
});

it('publishes a held edit into the slot it was made for when the eraser on the same preset becomes active', async () => {
  const s = await start();
  s.tools.selectPreset(softRound, 'eraser');
  s.tools.chooseTool('brush');
  flush();
  expect(await change(s, 'flow', 30)).toMatchObject({ value: 'published' });
  flush();
  const eraserFlow = s.tools.eraser().flow;
  const upload = hold(s);
  const held = change(s, 'flow', 74);
  await upload.started;
  s.tools.chooseTool('eraser');
  flush();
  upload.ok();
  expect(await held).toMatchObject({ value: 'published' });
  flush();
  expect(s.tools.eraser().flow).toBeCloseTo(eraserFlow);
  s.tools.chooseTool('brush');
  flush();
  expect(s.tools.brush().flow).toBeCloseTo(0.74);
});

it('selects no copy and rolls back no source field written while storage writes the copy', async () => {
  const s = await start();
  expect(await change(s, 'flow', 50)).toMatchObject({ value: 'published' });
  flush();
  const checkpoint = s.editor.checkpoint();
  const addStored = s.library.addStored;
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let started!: () => void;
  const writing = new Promise<void>((resolve) => (started = resolve));
  vi.spyOn(s.library, 'addStored').mockImplementation(async (...args) => {
    started();
    await released;
    return addStored(...args);
  });
  const saved = s.editor.saveAs('Soft round 2', checkpoint);
  await writing;
  expect(await change(s, 'flow', 76)).toMatchObject({ value: 'published' });
  s.tools.selectPreset(ribbon, 'brush');
  flush();
  release();
  expect(await saved).toBe(true);
  flush();
  expect(s.library.presets().some((preset) => preset.name === 'Soft round 2')).toBe(true);
  expect(s.tools.preset()).toBe(ribbon);
  s.tools.selectPreset(softRound, 'brush');
  flush();
  expect(s.tools.brush().flow).toBeCloseTo(0.76);
});

it('never brings back a stored document edit of a preset reset while the page loads, whenever the reset lands', async () => {
  let s = await start();
  // The reset is queued as the restore checks the stored edit's fields against the ledger, in each of its two rounds of
  // checks (before and after resolving the edit) and a few microtasks after it, so it lands between every two steps of
  // the restore's merge.
  for (let check = 0; check < 2; check++) {
    for (let depth = 0; depth < 4; depth++) {
      let reset = false;
      s = await reload(s, (booting) => {
        const overtakes = booting.tools.writes.overtakes;
        let first: unknown;
        let rounds = -1;
        vi.spyOn(booting.tools.writes, 'overtakes').mockImplementation((...args) => {
          first ??= args[1];
          if (args[1] === first && ++rounds === check) {
            let queued = Promise.resolve();
            for (let step = 0; step < depth; step++) {
              queued = queued.then(() => undefined);
            }

            void queued.then(() => {
              reset = true;
              booting.tools.resetPreset(softRound);
            });
          }

          return overtakes(...args);
        });
      });
      await settled(() => false);
      flush();
      const context = `reset ${depth} microtasks after round ${check} of checks`;
      expect(reset, context).toBe(true);
      expect(s.tools.documentEdit(softRound), context).toBeUndefined();
      expect(s.tools.brush().engine?.id, context).not.toBe('abr');
      // The next round restores the ABR edit again.
      expect(await change(s, 'abr-scattering-useScattering', true)).toMatchObject({ value: 'published' });
      flush();
    }
  }
}, 60_000);

it('keeps the size set while the page loads with sizes shared, on the preset the stored state chose', async () => {
  const s = await start(false);
  s.tools.selectPreset(ribbon, 'brush');
  s.tools.updateBrush({ size: 81 });
  const reopened = await reload(s, (booting) => {
    booting.tools.setSharedSize(true);
    booting.tools.updateBrush({ size: 53 });
  });
  expect(reopened.tools.preset()).toBe(ribbon);
  expect(reopened.tools.sharedSize()).toBe(true);
  expect(reopened.tools.brush().size).toBe(53);
});

it('publishes a held edit after a preview puts back a snapshot that changes nothing', async () => {
  const s = await start();
  expect(await change(s, 'flow', 30)).toMatchObject({ value: 'published' });
  flush();
  const upload = hold(s);
  const held = change(s, 'flow', 74);
  await upload.started;
  s.tools.restoreSnapshot(s.tools.snapshot());
  flush();
  upload.ok();
  expect(await held).toMatchObject({ value: 'published' });
  flush();
  expect(s.tools.brush().flow).toBeCloseTo(0.74);
});

it('keeps what Cancel puts back while the page loads, the stroke members it keeps included', async () => {
  const s = await start(false);
  s.tools.updateBrush({
    stroke: { ...s.tools.currentBrush().stroke, catchUp: !s.tools.currentBrush().stroke.catchUp }
  });
  const stored = s.tools.currentBrush().stroke.catchUp;
  const reopened = await reload(s, (booting) => booting.editor.revert(booting.editor.checkpoint()));
  expect(reopened.tools.brush().stroke.catchUp).toBe(!stored);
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

const eraserPreset = 'builtin:eraser';

/** The owner of the tools' own fields among the reference's stamps. */
const toolsOwner = '';

/**
 * A field of the reference: one of Paint's, the ABR scatter of a preset's accepted document, or one of the tools' own:
 * the active tool and the brush tool's preset (`active`).
 */
type ReferenceField = ModelField | 'scatter' | 'tool' | 'active';

/**
 * The tools of one page as the reference holds them, apart from the tools themselves. Each preset has its own brush,
 * the saved one until written, which the brush tool paints with while it uses the preset (`active`); the eraser erases
 * with that brush at its own size (`eraserSize`, the eraser preset's field); each preset has the scatter of its
 * accepted document, absent for a round or ribbon document. `stamps` holds each field's latest write by owner: a
 * preset, or {@link toolsOwner}.
 */
type ReferencePage = {
  tool: 'brush' | 'eraser';
  active: string;
  values: Map<string, Brush>;
  eraserSize: number;
  accepted: Map<string, number | undefined>;
  stamps: Map<string, Map<ReferenceField, number>>;
};

/**
 * The reference the tools and the editor are checked against, written independently of them: a plain last-writer-wins
 * map. Every write, the board's, an edit's or a command's, takes the next stamp for each field it names under the field's
 * owner: the size of the eraser, which erases with the brush, is the eraser preset's; every other field is the preset's
 * the brush tool uses. A command writes every field it assigns, kept values included: choosing a preset writes the tool
 * and the brush tool's preset; resetting a preset writes all of its fields.
 *
 * The pending edits of a selection are one map from owner and field to the value, stamp and edit of its write; the
 * latest edit publishes each pending field still its field's latest write into its owner. A failed edit takes away the
 * pending fields it wrote itself; the rest are published again by a retry of their own, which owns them all. A selection
 * is a preset and a generation, which every choice of a preset, reset and reload starts anew.
 *
 * A reload merges the stored page with the page the user wrote while it loaded, field by field: each field the boot page
 * wrote keeps its value there, every other takes the stored one, an inactive preset's fields included.
 */
function createReference(saved: (id: string) => Brush, page: ReferencePage) {
  let stamp = 0;
  const reference: Reference = {
    page,
    generation: 0,
    pending: undefined,
    checkpoint: undefined,
    /** Publishes in which a later write took a pending field: the edit's late result was rejected for it. */
    rejected: 0,
    /** The brush the tools draw with now. */
    brush(): Brush {
      return shown(reference.page);
    },
    /** The scatter of the active preset's accepted document. */
    accepted(): number | undefined {
      return reference.page.accepted.get(reference.page.active);
    },
    /** Whether `write` is still its field's latest write. */
    holds(write: PendingWrite): boolean {
      return stampOf(reference.page, write.owner, write.field) === write.stamp;
    },
    /** What the studio should show: the brush with the pending fields still their field's latest write and owned as now. */
    echo(): { brush: Brush; scatter: number | undefined } {
      const page = reference.page;
      const brush = shown(page);
      let scatter = reference.accepted();
      for (const write of reference.current()?.fields.values() ?? []) {
        if (!reference.holds(write) || write.owner !== ownerOf(page, write.field)) {
          continue;
        }

        if (write.field === 'scatter') {
          scatter = write.value as number;
        } else {
          put(brush, write.field as ModelField, write.value);
        }
      }

      return { brush, scatter };
    },
    current(): ReferencePending | undefined {
      return reference.pending?.generation === reference.generation ? reference.pending : undefined;
    },
    /** A write by the board: the fields it changes, and the scalar fields it names, are written now. */
    board(patch: Partial<Brush>, target = reference.page): void {
      const before = shown(target);
      const after = { ...before, ...structuredClone(patch) };
      const named = scalarFields.filter((field) => field in patch);
      write(
        target,
        [...new Set([...differing(before, after), ...named])].map((field) => [field, read(after, field)] as const)
      );
    },
    /** An edit setting the echo's field to `value` (`scatter` the ABR group's). */
    edit(field: EditedField, value: number, edit: ReferenceEdit): void {
      const page = reference.page;
      const before = reference.echo();
      const after = structuredClone(before.brush);
      if (field === 'flow') {
        after.flow = value / 100;
      } else if (field === 'size') {
        after.size = value;
      } else if (field === 'smoothing') {
        after.stroke = { ...after.stroke, ...smoothing(after.stroke, value) };
      }

      const written: ReferenceField[] = field === 'scatter' ? ['scatter'] : differing(before.brush, after);
      const fields = new Map(reference.current()?.fields);
      stamp++;
      for (const name of written) {
        const owner = ownerOf(page, name);
        stampsOf(page, owner).set(name, stamp);
        const pending = { field: name, owner, value: name === 'scatter' ? value : read(after, name as ModelField) };
        fields.set(owner + '\n' + name, { ...pending, stamp, edit });
      }

      reference.pending = { generation: reference.generation, fields, latest: edit, reaccepted: false };
    },
    /** Publishes the current pending edits: last writer wins per field, each into its owner. */
    publish(): void {
      const pending = reference.current()!;
      for (const write of pending.fields.values()) {
        if (reference.holds(write)) {
          setValue(reference.page, write.owner, write.field, write.value);
        } else {
          reference.rejected++;
        }
      }

      reference.pending = undefined;
    },
    /**
     * The current edit failed: the pending fields it wrote are dropped. Returns the retry that publishes the rest, which
     * owns every field left, or `undefined` when none is left.
     */
    fail(): ReferenceEdit | undefined {
      const pending = reference.current()!;
      const rest = [...pending.fields].filter(([, write]) => write.edit !== pending.latest);
      if (!rest.length) {
        reference.pending = undefined;
        return undefined;
      }

      const retry: ReferenceEdit = { label: `retry of ${pending.latest.label}`, retry: true };
      reference.pending = {
        generation: reference.generation,
        fields: new Map(rest.map(([key, write]) => [key, { ...write, edit: retry }])),
        latest: retry,
        reaccepted: false
      };
      return retry;
    },
    /** Chooses `preset` for the brush tool and activates it: a new selection, writing the tool and the preset. */
    select(preset: string, target = reference.page): void {
      write(target, [
        ['tool', 'brush'],
        ['active', preset]
      ]);
      if (target === reference.page) {
        reference.generation++;
      }
    },
    /** Resets `preset` to its saved settings and document: every field of it written, a new selection. */
    reset(preset: string, target = reference.page): void {
      stamp++;
      const stamps = stampsOf(target, preset);
      for (const field of [...modelFields, 'scatter'] as const) {
        stamps.set(field, stamp);
      }

      target.values.delete(preset);
      target.accepted.set(preset, undefined);
      if (target === reference.page && preset === target.active) {
        reference.generation++;
      }
    },
    /** Activates the brush or the eraser, the selection staying: both paint with the brush tool's preset. */
    chooseTool(tool: 'brush' | 'eraser', target = reference.page): void {
      write(target, [['tool', tool]]);
    },
    /**
     * Accepts the active preset's document again with the scatter `value`: a write of the scatter now, when it changes
     * the accepted one. An accepted document writes the fields it changes, so edits of the others still publish.
     */
    accept(value: number): void {
      if (value === reference.accepted()) {
        return;
      }

      write(reference.page, [['scatter', value]]);
      const pending = reference.current();
      if (pending) {
        pending.reaccepted = true;
      }
    },
    /** A page as a reload starts it: the brush tool on soft round, the saved brushes, no document edit, nothing written. */
    boot(eraserSize: number): ReferencePage {
      return {
        tool: 'brush',
        active: softRound,
        values: new Map(),
        eraserSize,
        accepted: new Map(),
        stamps: new Map()
      };
    },
    /** The page reloaded with the user writing `boot` while it loaded; see the reference's model. */
    reload(boot: ReferencePage): void {
      const stored = reference.page;
      const wrote = (owner: string, field: ReferenceField) => boot.stamps.get(owner)?.has(field) ?? false;
      const merged: ReferencePage = {
        tool: wrote(toolsOwner, 'tool') ? boot.tool : stored.tool,
        active: wrote(toolsOwner, 'active') ? boot.active : stored.active,
        values: new Map(),
        eraserSize: wrote(eraserPreset, 'size') ? boot.eraserSize : stored.eraserSize,
        accepted: new Map(),
        stamps: boot.stamps
      };
      for (const preset of [softRound, ribbon]) {
        const brush = structuredClone(presetBrush(stored, preset));
        for (const field of modelFields) {
          if (wrote(preset, field)) {
            put(brush, field, read(presetBrush(boot, preset), field));
          }
        }

        merged.values.set(preset, brush);
        merged.accepted.set(preset, (wrote(preset, 'scatter') ? boot : stored).accepted.get(preset));
      }

      reference.page = merged;
      reference.pending = undefined;
      reference.generation++;
    },
    /** What Cancel returns to, taken as the studio takes it: whenever the selection changes. */
    keep(): boolean {
      if (reference.checkpoint?.generation !== reference.generation) {
        reference.checkpoint = {
          generation: reference.generation,
          brush: reference.brush(),
          accepted: reference.accepted()
        };
        return true;
      }

      return false;
    },
    /**
     * Cancel: the checkpoint's brush and document, while its selection is still the current one. Cancel assigns every
     * field it puts back, kept values included.
     */
    revert(): void {
      const checkpoint = reference.checkpoint;
      if (checkpoint?.generation !== reference.generation) {
        return;
      }

      reference.pending = undefined;
      write(
        reference.page,
        modelFields.map((field) => [field, read(checkpoint.brush, field)] as const)
      );
      if (reference.accepted() !== checkpoint.accepted) {
        write(reference.page, [['scatter', checkpoint.accepted]]);
      }
    },
    /** The tools as a preview remembers them: the tool, the active preset, every preset's brush, the eraser's size. */
    snapshot(): ReferenceSnapshot {
      const page = reference.page;
      return structuredClone({
        tool: page.tool,
        active: page.active,
        values: page.values,
        eraserSize: page.eraserSize
      });
    },
    /**
     * A preview put back: every field that differs from `snapshot` is written back, as one write, and nothing else, so
     * a pending write of a field the snapshot keeps still publishes. Another active preset is a new selection.
     */
    restore(snapshot: ReferenceSnapshot): void {
      const page = reference.page;
      const fields: [string, ReferenceField, unknown][] = [];
      if (page.tool !== snapshot.tool) {
        fields.push([toolsOwner, 'tool', snapshot.tool]);
      }

      if (page.active !== snapshot.active) {
        fields.push([toolsOwner, 'active', snapshot.active]);
        reference.generation++;
      }

      if (page.eraserSize !== snapshot.eraserSize) {
        fields.push([eraserPreset, 'size', snapshot.eraserSize]);
      }

      for (const preset of [softRound, ribbon]) {
        const after = snapshot.values.get(preset) ?? saved(preset);
        for (const field of differing(presetBrush(page, preset), after)) {
          fields.push([preset, field, read(after, field)]);
        }
      }

      if (fields.length) {
        stamp++;
        for (const [owner, field, value] of fields) {
          stampsOf(page, owner).set(field, stamp);
          setValue(page, owner, field, value);
        }
      }
    }
  };
  return reference;

  /** The brush of `preset` on `target`: as last written, else as saved. */
  function presetBrush(target: ReferencePage, preset: string) {
    return target.values.get(preset) ?? saved(preset);
  }

  /** The brush `target`'s tools draw with: the active preset's, at the eraser's size while the eraser is active. */
  function shown(target: ReferencePage): Brush {
    const brush = structuredClone(presetBrush(target, target.active));
    if (target.tool === 'eraser') {
      brush.size = target.eraserSize;
    }

    return brush;
  }

  /** Whose field `field` of the brush shown on `target` is; see the reference's model. */
  function ownerOf(target: ReferencePage, field: ReferenceField) {
    if (field === 'tool' || field === 'active') {
      return toolsOwner;
    }

    return field === 'size' && target.tool === 'eraser' ? eraserPreset : target.active;
  }

  function stampsOf(target: ReferencePage, owner: string) {
    const stamps = target.stamps.get(owner) ?? new Map<ReferenceField, number>();
    target.stamps.set(owner, stamps);
    return stamps;
  }

  function stampOf(target: ReferencePage, owner: string, field: ReferenceField) {
    return target.stamps.get(owner)?.get(field);
  }

  /** Writes each field of `fields` with its value, owned as `target` owns it now, under one new stamp. */
  function write(target: ReferencePage, fields: readonly (readonly [ReferenceField, unknown])[]) {
    if (!fields.length) {
      return;
    }

    stamp++;
    const owners = fields.map(([field]) => ownerOf(target, field));
    for (const [index, [field, value]] of fields.entries()) {
      stampsOf(target, owners[index]!).set(field, stamp);
      setValue(target, owners[index]!, field, value);
    }
  }

  /** Sets the field `field` of `owner` on `target` to `value`. */
  function setValue(target: ReferencePage, owner: string, field: ReferenceField, value: unknown) {
    if (field === 'tool') {
      target.tool = value as ReferencePage['tool'];
    } else if (field === 'active') {
      target.active = value as string;
    } else if (owner === eraserPreset) {
      target.eraserSize = value as number;
    } else if (field === 'scatter') {
      target.accepted.set(owner, value as number | undefined);
    } else {
      const brush = structuredClone(presetBrush(target, owner));
      put(brush, field, value);
      target.values.set(owner, brush);
    }
  }
}

/** The reference's state and actions; see `createReference`. Named, since the reference refers to itself. */
type Reference = {
  page: ReferencePage;
  generation: number;
  pending: ReferencePending | undefined;
  checkpoint: { generation: number; brush: Brush; accepted: number | undefined } | undefined;
  rejected: number;
  brush(): Brush;
  accepted(): number | undefined;
  holds(write: PendingWrite): boolean;
  echo(): { brush: Brush; scatter: number | undefined };
  current(): ReferencePending | undefined;
  board(patch: Partial<Brush>, target?: ReferencePage): void;
  edit(field: EditedField, value: number, edit: ReferenceEdit): void;
  publish(): void;
  fail(): ReferenceEdit | undefined;
  select(preset: string, target?: ReferencePage): void;
  reset(preset: string, target?: ReferencePage): void;
  chooseTool(tool: 'brush' | 'eraser', target?: ReferencePage): void;
  accept(value: number): void;
  boot(eraserSize: number): ReferencePage;
  reload(boot: ReferencePage): void;
  keep(): boolean;
  revert(): void;
  snapshot(): ReferenceSnapshot;
  restore(snapshot: ReferenceSnapshot): void;
};

/** The tools as the reference's preview remembers them; see the reference's `snapshot`. */
type ReferenceSnapshot = Pick<ReferencePage, 'tool' | 'active' | 'values' | 'eraserSize'>;

/** The pending edits of a selection in the reference; see `createReference`. */
type ReferencePending = {
  generation: number;
  fields: Map<string, PendingWrite>;
  latest: ReferenceEdit;
  /** The preset's document was accepted again while the latest edit uploaded: it is rebased and uploaded again. */
  reaccepted: boolean;
};

/** A pending write of the reference: the field, its owner and value, the stamp of the write, and the edit that made it. */
type PendingWrite = { field: ReferenceField; owner: string; value: unknown; stamp: number; edit: ReferenceEdit };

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

/**
 * What `start` should leave, worked out from the library and the document schema, not the tools: the scatter of soft
 * round's document with its scattering switched on, and the eraser's size in a fresh editor.
 */
function startFixture(s: Scope) {
  const brush = savedBrush(s, softRound);
  const round = brushView(roundDocumentText(s.library.find(softRound), brush), brush);
  const scattered = brushView(getBrushSetting('abr-scattering-useScattering')!.write(round, true as never), brush);
  return { scatter: scattered.values.scattering.scatter, eraserSize: defaultBrush().size };
}

/** A preset's saved settings as a whole brush, read from the library, not the tools. */
function savedBrush(s: Scope, id: string): Brush {
  return { ...defaultBrush(), ...structuredClone(s.library.find(id)!.settings) };
}

/**
 * Accepts the active preset's document again with the scatter `value`, as a caller of the tools' document edits does:
 * the document resolved first, then accepted and drawn in one turn. Returns the turn's part.
 */
async function prepareAccept(s: Scope, value: number) {
  const id = s.tools.preset();
  const text = getBrushSetting('abr-scattering-scatter')!.write(
    brushView(s.tools.documentText(id)!, s.tools.currentBrush()),
    value as never
  );
  const images = await s.library.assets(s.library.find(id)!);
  const { resolveDraft } = await loadAbrConversion();
  const { engine, resources } = await resolveDraft(text, images._unsafeUnwrap());
  return () => {
    s.tools.setDocumentEdit(id, text, engine, resources);
    s.tools.updateBrush({ engine }, { writer: 'studio' });
  };
}

/** What the user does while a reloaded page loads, in the model run: see `bootActions`. */
type BootAction =
  | { kind: 'board'; patch: Partial<Brush> }
  | { kind: 'studio flow'; value: number }
  | { kind: 'select'; preset: string }
  | { kind: 'reset' }
  | { kind: 'eraser'; size: number }
  | { kind: 'brush tool' };

/** Up to three things the user does while a page loads. */
function bootActions(random: ReturnType<typeof generator>): BootAction[] {
  return Array.from({ length: random.int(0, 3) }, (): BootAction => {
    const roll = random.next();
    if (roll < 0.3) {
      return {
        kind: 'board',
        patch: random.pick([
          { size: random.int(5, 200) },
          { opacity: random.int(1, 20) / 20 },
          { flow: random.int(1, 20) / 20 }
        ])
      };
    }

    if (roll < 0.45) {
      return { kind: 'studio flow', value: random.int(5, 95) };
    }

    if (roll < 0.65) {
      return { kind: 'select', preset: random.pick([softRound, ribbon]) };
    }

    if (roll < 0.75) {
      return { kind: 'reset' };
    }

    if (roll < 0.9) {
      return { kind: 'eraser', size: random.int(5, 200) };
    }

    return { kind: 'brush tool' };
  });
}

const runs = 60;
const turnsPerRun = 9;

it(`matches a reference of last writer wins per field over ${runs} seeded runs of random interleavings`, async () => {
  const stats: Record<string, number> = {
    runs: 0,
    turns: 0,
    editorWrites: 0,
    eraserEdits: 0,
    boardWrites: 0,
    eraserWrites: 0,
    sameSizes: 0,
    selections: 0,
    pairedEdits: 0,
    switchReturns: 0,
    toolSwitches: 0,
    resets: 0,
    reverts: 0,
    previews: 0,
    accepts: 0,
    reacceptedUploads: 0,
    reloads: 0,
    reloadsOnRibbon: 0,
    reloadsWithDraft: 0,
    bootBoard: 0,
    bootStudio: 0,
    bootSelects: 0,
    bootResets: 0,
    bootEraser: 0,
    bootBrushTool: 0,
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
    const saved = (id: string) => savedBrush(s, id);
    // The run starts from the fixture `start` makes, worked out apart from the tools: soft round as saved with its
    // scattering switched on, the eraser at a fresh editor's size.
    const fixture = startFixture(s);
    const reference = createReference(saved, {
      tool: 'brush',
      active: softRound,
      values: new Map(),
      eraserSize: fixture.eraserSize,
      accepted: new Map([[softRound, fixture.scatter]]),
      stamps: new Map()
    });
    const bootEraserSize = fixture.eraserSize;
    let checkpoint = s.editor.checkpoint();
    reference.keep();
    const edits: ReferenceEdit[] = [];
    let failures = 0;
    let operatorErrors = 0;
    const trace: string[] = [];
    stats.runs!++;

    // The last turns drain: every upload still held succeeds, so every edit's outcome is checked, those uploading
    // again included.
    for (
      let turn = 0;
      turn <= turnsPerRun || (turn < turnsPerRun + 5 && uploads.some((upload) => !upload.done));
      turn++
    ) {
      const drain = turn >= turnsPerRun;
      stats.turns!++;
      if (!drain && turn > 0 && random.next() < 0.14) {
        // A reload: the edits still uploading never publish; the tools come back as last published, merged field by
        // field with what the user does while the page loads.
        for (const upload of uploads.filter((item) => !item.done)) {
          upload.edit.uploading = false;
          upload.edit.expected = 'superseded';
        }

        operatorErrors += s.operatorErrors.mock.calls.length;
        const actions = bootActions(random);
        stats.reloadsOnRibbon! += reference.page.active === ribbon ? 1 : 0;
        stats.reloadsWithDraft! += [...reference.page.accepted.values()].some((scatter) => scatter !== undefined)
          ? 1
          : 0;
        const boot = reference.boot(bootEraserSize);
        const studio: Promise<unknown>[] = [];
        s = await reload(s, (booting) => {
          for (const action of actions) {
            if (action.kind === 'board') {
              booting.tools.updateBrush(action.patch);
              reference.board(action.patch, boot);
              stats.bootBoard!++;
            } else if (action.kind === 'studio flow') {
              // A round or ribbon document: the edit publishes at once.
              const flow = Math.round(booting.tools.currentBrush().flow * 100);
              const value = action.value === flow ? action.value + 1 : action.value;
              studio.push(Promise.resolve(change(booting, 'flow', value)));
              reference.board({ flow: value / 100 }, boot);
              stats.bootStudio!++;
            } else if (action.kind === 'select') {
              booting.tools.selectPreset(action.preset, 'brush');
              reference.select(action.preset, boot);
              stats.bootSelects!++;
            } else if (action.kind === 'reset') {
              booting.tools.resetPreset(boot.active);
              reference.reset(boot.active, boot);
              stats.bootResets!++;
            } else if (action.kind === 'eraser') {
              booting.tools.chooseTool('eraser');
              reference.chooseTool('eraser', boot);
              booting.tools.updateBrush({ size: action.size });
              reference.board({ size: action.size }, boot);
              stats.bootEraser!++;
            } else {
              booting.tools.chooseTool('brush');
              reference.chooseTool('brush', boot);
              stats.bootBrushTool!++;
            }
          }
        });
        for (const result of await Promise.all(studio)) {
          expect(result, `seed ${seed}: the studio's flow while the page loads`).toMatchObject({
            status: 'committed',
            value: 'published'
          });
        }

        for (const upload of uploads.filter((item) => !item.done)) {
          upload.done = true;
          upload.settle(ok(undefined));
        }

        await settled(() => edits.every((edit) => edit.uploading || edit.actual !== undefined));
        queue(s);
        trace.push(`reload, the user doing ${JSON.stringify(actions)} meanwhile`);
        stats.reloads!++;
        reference.reload(boot);
        checkFields(`seed ${seed}, turn ${turn}, after reload:\n${trace.join('\n')}`);
        // The studio of the reloaded page takes its own checkpoint.
        reference.keep();
        checkpoint = s.editor.checkpoint();
      }

      const madeThisTurn: ReferenceEdit[] = [];
      const settledThisTurn: { edit: ReferenceEdit; ok: boolean }[] = [];
      if (!drain && reference.accepted() !== undefined && random.next() < 0.15) {
        // The active preset's document accepted again, whole, by another caller of the tools: first in its turn, since
        // resolving it takes turns of its own.
        const value = random.int(0, 300);
        const accept = await prepareAccept(s, value);
        trace.push(`accept a document with scatter ${value}`);
        stats.accepts!++;
        accept();
        reference.accept(value);
        checkShown(s.editor.latest()!, `seed ${seed}, turn ${turn}, after accepting:\n${trace.join('\n')}\nlatest`);
      }

      const steps = drain ? uploads.filter((upload) => !upload.done).length : random.int(1, 3);
      for (let op = steps; op > 0; op--) {
        const roll = drain ? 0 : random.next();
        const open = uploads.filter((upload) => !upload.done);
        if (roll < 0.2 && open.length) {
          const upload = drain ? open[0]! : random.pick(open);
          const succeeded = drain || random.next() < 0.55;
          upload.done = true;
          upload.settle(succeeded ? ok(undefined) : err(engineError('failed', 'refused')));
          settledThisTurn.push({ edit: upload.edit, ok: succeeded });
          trace.push(`settle ${upload.edit.label} ${succeeded ? 'ok' : 'fail'}`);
          stats.settles!++;
        } else if (roll < 0.5) {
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
            trace.push(`edit ${edit.label} on ${reference.page.active} with the ${reference.page.tool}`);
            stats.editorWrites!++;
            stats.eraserEdits! += reference.page.tool === 'eraser' ? 1 : 0;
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
        } else if (roll < 0.62) {
          // Built from the reference's brush, so a stroke the tools got wrong is not copied into both sides.
          const brush = reference.brush();
          const kind = random.pick(['size', 'opacity', 'catchUp', 'smoothing'] as const);
          const patch: Partial<Brush> =
            kind === 'size'
              ? { size: brush.size === 77 ? 78 : random.int(5, 200) }
              : kind === 'opacity'
                ? { opacity: random.int(1, 20) / 20 }
                : kind === 'catchUp'
                  ? { stroke: { ...brush.stroke, catchUp: !brush.stroke.catchUp } }
                  : { stroke: { ...brush.stroke, ...smoothing(brush.stroke, random.int(0, 22)) } };
          trace.push(`board ${JSON.stringify(patch)} with the ${reference.page.tool}`);
          stats.boardWrites!++;
          stats.eraserWrites! += reference.page.tool === 'eraser' && 'size' in patch ? 1 : 0;
          s.tools.updateBrush(patch);
          reference.board(patch);
        } else if (roll < 0.66) {
          // The board sets the size the brush has: an explicit write all the same.
          const size = reference.brush().size;
          trace.push(`board setSize ${size}`);
          stats.sameSizes!++;
          const dispatched = s.operators.dispatch('brush.setSize', { size });
          expect(s.tools.currentBrush().size).toBe(size);
          void Promise.resolve(dispatched).then((outcome) => expect(outcome).toMatchObject({ status: 'committed' }));
          reference.board({ size });
        } else if (roll < 0.72) {
          const next = reference.page.active === softRound ? ribbon : softRound;
          trace.push(`select ${next}`);
          stats.selections!++;
          s.tools.selectPreset(next, 'brush');
          reference.select(next);
        } else if (roll < 0.75) {
          // Another preset and back within one action: a new selection of the same preset all the same.
          const back = reference.page.active;
          const other = back === softRound ? ribbon : softRound;
          trace.push(`select ${other} and back`);
          stats.switchReturns!++;
          s.tools.selectPreset(other, 'brush');
          reference.select(other);
          s.tools.selectPreset(back, 'brush');
          reference.select(back);
        } else if (roll < 0.79) {
          trace.push(`reset ${reference.page.active}`);
          stats.resets!++;
          s.tools.resetPreset(reference.page.active);
          reference.reset(reference.page.active);
        } else if (roll < 0.87) {
          const tool = reference.page.tool === 'brush' ? 'eraser' : 'brush';
          trace.push(`choose the ${tool}`);
          stats.toolSwitches!++;
          s.tools.chooseTool(tool);
          reference.chooseTool(tool);
        } else if (roll < 0.93) {
          trace.push('cancel');
          stats.reverts!++;
          s.editor.revert(checkpoint);
          reference.revert();
        } else {
          // A preview, as the Lab's: the tools remembered, up to two changes, and the tools put back in one action.
          const snapshot = s.tools.snapshot();
          const remembered = reference.snapshot();
          const changes: string[] = [];
          for (let count = random.int(0, 2); count > 0; count--) {
            const kind = random.pick(['size', 'opacity', 'tool', 'select'] as const);
            if (kind === 'size' || kind === 'opacity') {
              const patch = kind === 'size' ? { size: random.int(5, 200) } : { opacity: random.int(1, 20) / 20 };
              s.tools.updateBrush(patch);
              reference.board(patch);
              changes.push(JSON.stringify(patch));
            } else if (kind === 'tool') {
              const tool = reference.page.tool === 'brush' ? 'eraser' : 'brush';
              s.tools.chooseTool(tool);
              reference.chooseTool(tool);
              changes.push(`the ${tool}`);
            } else {
              const next = reference.page.active === softRound ? ribbon : softRound;
              s.tools.selectPreset(next, 'brush');
              reference.select(next);
              changes.push(`select ${next}`);
            }
          }

          s.tools.restoreSnapshot(snapshot);
          reference.restore(remembered);
          trace.push(`preview ${changes.join(', ') || 'nothing'} and put the tools back`);
          stats.previews!++;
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
      // settled in it publish, fail, are overtaken, or, when the document was accepted again meanwhile, upload again.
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
        const current = reference.current();
        if (current?.latest !== edit) {
          edit.uploading = false;
          edit.expected = 'superseded';
        } else if (succeeded && current.reaccepted) {
          // Rebased over the document accepted meanwhile, resolved and uploaded again.
          current.reaccepted = false;
          trace.push(`${edit.label} uploads again`);
          stats.reacceptedUploads!++;
          waiting.push(edit);
          expectedUploads++;
        } else if (succeeded) {
          edit.uploading = false;
          edit.expected = 'published';
          reference.publish();
        } else {
          edit.uploading = false;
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

    /**
     * The tools against the reference, field by field: the active tool and preset, the brush, the view, the drawn and
     * shown documents, the eraser's size, and every other preset's remembered brush and accepted document.
     */
    function checkFields(context: string) {
      const page = reference.page;
      expect([s.tools.tool(), s.tools.preset()], `${context}\ntool and preset`).toEqual([page.tool, page.active]);
      checkBrush(s.tools.brush(), reference.brush(), `${context}\nbrush`);
      checkShown(s.editor.view()!, `${context}\nview`);
      expect(scatterOf(s.tools.brush()), `${context}\ndrawn scatter`).toBe(reference.accepted());
      expect(s.tools.eraser().size, `${context}\neraser size`).toBe(page.eraserSize);
      if (page.active === ribbon) {
        expect(s.tools.brush().engine?.id, context).toBe('ribbon');
      }

      for (const preset of [softRound, ribbon].filter((id) => id !== page.active)) {
        const remembered = { ...saved(preset), ...s.tools.rememberedChanges(preset) };
        checkBrush(remembered, page.values.get(preset) ?? saved(preset), `${context}\n${preset} remembered`);
        expect(
          scatterOf({ engine: s.tools.documentEdit(preset)?.engine } as Brush),
          `${context}\n${preset} document`
        ).toBe(page.accepted.get(preset));
      }
    }

    /** `actual` against `expected`, field by field, but the fields `skip` names. */
    function checkBrush(actual: Brush, expected: Brush, context: string, skip: readonly ModelField[] = []) {
      for (const field of modelFields.filter((name) => !skip.includes(name))) {
        const want = read(expected, field);
        if (typeof want === 'number') {
          expect(read(actual, field) as number, `${context} ${field}`).toBeCloseTo(want, 9);
        } else {
          expect(read(actual, field), `${context} ${field}`).toEqual(want);
        }
      }
    }

    /** A document as the studio shows it, `view` or `latest`, against the reference's echo, field by field. */
    function checkShown(view: NonNullable<ReturnType<Scope['editor']['view']>>, context: string) {
      const echo = reference.echo();
      checkBrush(view.brush, echo.brush, context);
      if (echo.scatter !== undefined) {
        expect(view.values.scattering.scatter, `${context} scatter`).toBe(echo.scatter);
      }
    }
  }

  // Every kind of step occurred and every outcome: editor and board writes, with the brush and with the eraser, sizes
  // set to their own value, preset changes, a preset left and chosen again in one action, tool switches, resets,
  // cancels, documents accepted again under a held edit, reloads over another preset and over a document edit with
  // every kind of action while loading, settled uploads, retries after a failed edit, and late results a later write
  // overtook.
  const counts = { ...stats, ...outcomes };
  expect(
    Object.values(counts).every((count) => count > 0),
    JSON.stringify(counts)
  ).toBe(true);
}, 300_000);

/** Waits, a macrotask at a time and at most 200, until `done`. */
async function settled(done: () => boolean) {
  for (let wait = 0; wait < 200 && !done(); wait++) {
    await new Promise((next) => setTimeout(next, 0));
  }
}
