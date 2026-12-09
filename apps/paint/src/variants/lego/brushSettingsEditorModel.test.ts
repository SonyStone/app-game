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
import { engineError, type PaintError } from '../../shared/errors';
import { getBrushSetting } from '../../features/brush-editor';
import { createBrushLibrary, createBrushStorage, loadAbrConversion } from '../../features/brush-library';
import {
  createOperatorDispatcher,
  createOperatorRegistry,
  createPaintOperators,
  type PaintOperatorSession
} from '../../features/operators';
import { createPaintProperties } from '../../features/properties';
import {
  brushField,
  brushFieldPaths,
  changedBrushFields,
  createBrushSettingsEditor,
  createBrushTools,
  type BrushEdit,
  type BrushFieldPath,
  type BrushStudioSession
} from '../../features/brush';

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

/** A brush editing scope as the app has it: the tools, the editor, and its settings as properties and operators. */
function open() {
  return createRoot((dispose) => {
    disposers.push(dispose);
    const onError = vi.fn();
    const operatorErrors = vi.fn();
    const storage = createBrushStorage({ name: crypto.randomUUID(), onError });
    const library = createBrushLibrary({ storage, onError });
    const tools = createBrushTools({ library, storage });
    const engine = {
      putResources: vi.fn<(resources: readonly unknown[]) => Promise<Result<void, PaintError>>>(async () => ok(undefined))
    };
    const editor = createBrushSettingsEditor({ tools, brush: tools.brush, library, engine } as unknown as BrushStudioSession);
    const owners = { tools, brushSettings: editor } as unknown as PaintOperatorSession;
    const properties = createPaintProperties(owners, { state: () => ({ nodes: [] }) });
    const operators = createOperatorDispatcher(owners, createOperatorRegistry(createPaintOperators()), {
      onError: operatorErrors
    });
    return { library, tools, editor, properties, operators, engine, operatorErrors };
  });
}

type Scope = ReturnType<typeof open>;

/** Soft round chosen, with scattering switched on (the ABR renderer) unless `abr` is false. */
async function start(abr = true) {
  const s = open();
  await s.tools.loaded;
  s.tools.selectPreset(softRound, 'brush');
  flush();
  if (abr) {
    expect(await change(s, 'abr-scattering-useScattering', true)).toEqual({ status: 'ok', value: 'published' });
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
  expect(await raised).toEqual({ status: 'ok', value: 'superseded' });
  expect(await scattered).toEqual({ status: 'ok', value: 'published' });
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
  expect(await raised).toEqual({ status: 'ok', value: 'superseded' });
  expect(await lowered).toEqual({ status: 'ok', value: 'published' });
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
  expect(await edit).toEqual({ status: 'ok', value: 'published' });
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
    expect(await edit, settle).toEqual({ status: 'ok', value: 'superseded' });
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
  expect(await change(s, 'flow', 41)).toEqual({ status: 'ok', value: 'published' });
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
  expect([available(), s.properties.prepareWrite(key, 150).status]).toEqual([true, 'disabled']);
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
  expect(curved).toMatchObject({ status: 'failed', message: expect.stringContaining('cannot apply document bindings') });
  flush();
  expect(s.editor.editError()).toBe(curved.status === 'failed' && curved.message);
  expect(s.tools.currentBrush()).toBe(before.brush);
  expect(s.editor.view()!.text).toBe(before.text);

  expect(await change(s, 'flow', 43)).toEqual({ status: 'ok', value: 'published' });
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
    readFileSync(resolve(root, 'packages/abr-parser/tests/fixtures/researched/containers/patterns2-gray-alpha-opaque.abr'))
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
    { status: 'ok', value: 'superseded' },
    { status: 'ok', value: 'superseded' },
    { status: 'ok', value: 'published' }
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
    expect(results.filter((result) => result.status === 'ok' && result.value === 'published')).toHaveLength(1);
    expect(s.engine.putResources.mock.calls.length - uploads).toBe(1);
    expect(row(s, 'abr-scattering-scatter')).toBe(59 + round);
  }

  // Twenty moves dispatch in about 30 ms on an M-series Mac, most of it the setting's own document patch; the bound
  // only catches a return to resolving every move.
  const median = dispatch.sort((a, b) => a - b)[3]!;
  expect(median).toBeLessThan(250);
});

/**
 * The reference the editor is checked against: Paint's fields as plain values, one ledger of write numbers per preset
 * and field, one pending record per selection, and last writer wins per field when the latest edit publishes.
 */
function createReference(s: Scope) {
  const scatter = () => (s.tools.currentBrush().engine?.settings as AbrBrushSettings).values.scattering.scatter;
  const reference = {
    selection: { preset: softRound, generation: 0 },
    brush: structuredClone(s.tools.currentBrush()) as Brush,
    accepted: scatter() as number | undefined,
    pending: undefined as
      | {
          selection: { preset: string; generation: number };
          fields: Map<BrushFieldPath, { value: unknown; sequence: number }>;
          scatter: number | undefined;
          latest: ReferenceEdit;
        }
      | undefined,
    sequence: 0,
    ledger: new Map<BrushFieldPath, number>(),
    /** What the studio should show: the brush with the pending fields still their field's latest write. */
    echo() {
      const pending = this.current();
      const brush = structuredClone(this.brush);
      for (const [path, field] of pending?.fields ?? []) {
        if (this.ledger.get(path) === field.sequence) {
          put(brush, path, field.value);
        }
      }

      return { brush, scatter: pending ? pending.scatter : this.accepted };
    },
    current() {
      const pending = this.pending;
      return pending && same(pending.selection, this.selection) ? pending : undefined;
    },
    record(paths: readonly BrushFieldPath[]) {
      const sequence = ++this.sequence;
      for (const path of paths) {
        this.ledger.set(path, sequence);
      }

      return sequence;
    },
    /** A write by the board: the fields it changes are written now. */
    board(patch: Partial<Brush>) {
      const after = { ...this.brush, ...structuredClone(patch) };
      this.record(changedBrushFields(this.brush, after));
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

      const written = changedBrushFields(before.brush, after);
      const sequence = this.record(written);
      const fields = new Map(this.current()?.fields);
      for (const path of written) {
        fields.set(path, { value: brushField(after, path), sequence });
      }

      this.pending = {
        selection: this.selection,
        fields,
        scatter: field === 'scatter' ? value : before.scatter,
        latest: edit
      };
    },
    /** Publishes the current pending record: last writer wins per field. */
    publish() {
      const pending = this.current()!;
      const after = structuredClone(this.brush);
      for (const [path, field] of pending.fields) {
        if (this.ledger.get(path) === field.sequence) {
          put(after, path, field.value);
        }
      }

      this.record(changedBrushFields(this.brush, after));
      this.brush = after;
      this.accepted = pending.scatter;
      this.pending = undefined;
    },
    /** Another preset chosen: its brush is the tools' business; its ledger and accepted document are its own. */
    select(preset: string) {
      this.ledgers.set(this.selection.preset, this.ledger);
      this.selection = { preset, generation: this.selection.generation + 1 };
      this.ledger = this.ledgers.get(preset) ?? new Map();
      this.brush = structuredClone(s.tools.currentBrush());
      this.accepted = preset === softRound ? scatter() : undefined;
    },
    ledgers: new Map<string, Map<BrushFieldPath, number>>()
  };
  return reference;

  function same(a: { preset: string; generation: number }, b: { preset: string; generation: number }) {
    return a.preset === b.preset && a.generation === b.generation;
  }

  function put(brush: Brush, path: BrushFieldPath, value: unknown) {
    if (path.startsWith('stroke.')) {
      brush.stroke = { ...brush.stroke, [path.slice(7)]: value };
    } else {
      Object.assign(brush, { [path]: value });
    }
  }
}

type EditedField = 'flow' | 'size' | 'smoothing' | 'scatter';

/** One edit in the reference run: how it should end, once known, and how it did. */
type ReferenceEdit = {
  label: string;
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
  const stats = { runs: 0, turns: 0, editorWrites: 0, boardWrites: 0, selections: 0, settles: 0 } as Record<
    string,
    number
  >;
  const outcomes: Record<string, number> = { published: 0, superseded: 0, failed: 0 };
  for (let seed = 1; seed <= runs; seed++) {
    const random = generator(seed);
    const s = await start();
    const uploads: { settle: (result: Result<void, PaintError>) => void; edit: ReferenceEdit; done?: boolean }[] = [];
    let expectedUploads = 0;
    s.engine.putResources.mockImplementation(
      () =>
        new Promise((settle) => {
          const edit = waiting.shift();
          expect(edit, `seed ${seed}: an upload no edit should make`).toBeDefined();
          uploads.push({ settle, edit: edit! });
        })
    );
    const waiting: ReferenceEdit[] = [];
    const reference = createReference(s);
    const edits: ReferenceEdit[] = [];
    let failures = 0;
    const trace: string[] = [];
    stats.runs!++;

    for (let turn = 0; turn < turnsPerRun; turn++) {
      stats.turns!++;
      const madeThisTurn: ReferenceEdit[] = [];
      const settledThisTurn: { edit: ReferenceEdit; ok: boolean }[] = [];
      for (let op = random.int(1, 3); op > 0; op--) {
        const roll = random.next();
        const open = uploads.filter((upload) => !upload.done);
        if (roll < 0.25 && open.length) {
          const upload = random.pick(open);
          const succeeded = random.next() < 0.6;
          upload.done = true;
          upload.settle(succeeded ? ok(undefined) : err(engineError('failed', 'refused')));
          settledThisTurn.push({ edit: upload.edit, ok: succeeded });
          trace.push(`settle ${upload.edit.label} ${succeeded ? 'ok' : 'fail'}`);
          stats.settles!++;
        } else if (roll < 0.6) {
          const echo = reference.echo();
          const onSoftRound = reference.selection.preset === softRound;
          const field = random.pick<EditedField>(
            onSoftRound ? ['flow', 'size', 'smoothing', 'scatter'] : ['flow', 'size', 'smoothing']
          );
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
          trace.push(`edit ${edit.label} on ${reference.selection.preset}`);
          stats.editorWrites!++;
          const result =
            field === 'size'
              ? s.editor
                  .edit(getBrushSetting('size')!.write(s.editor.latest()!, value as never))
                  .then((edited) => edited.status)
              : Promise.resolve(change(s, field === 'scatter' ? 'abr-scattering-scatter' : field, value)).then(
                  (dispatched) =>
                    dispatched.status === 'ok' ? (dispatched.value as BrushEdit['status']) : dispatched.status
                );
          void result.then((status) => {
            edit.actual = status as BrushEdit['status'];
            if (status === 'failed' && field !== 'size') {
              failures++;
            }
          });
          reference.edit(field, value, edit);
          if (onSoftRound) {
            madeThisTurn.push(edit);
          } else {
            // Ribbon documents publish at once.
            reference.publish();
            edit.expected = 'published';
          }
        } else if (roll < 0.85) {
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
        } else {
          const next = reference.selection.preset === softRound ? ribbon : softRound;
          trace.push(`select ${next}`);
          stats.selections!++;
          s.tools.selectPreset(next, 'brush');
          reference.select(next);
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
          reference.pending = undefined;
        }
      }

      const settledAll = () =>
        uploads.length === expectedUploads && edits.every((edit) => edit.uploading || edit.actual !== undefined);
      for (let wait = 0; wait < 200 && !settledAll(); wait++) {
        await new Promise((done) => setTimeout(done, 0));
      }

      flush();
      const context = `seed ${seed}, turn ${turn}:\n${trace.join('\n')}`;
      expect(uploads.length, context).toBe(expectedUploads);
      for (const edit of edits) {
        expect([edit.label, edit.uploading ? undefined : edit.actual], context).toEqual([
          edit.label,
          edit.uploading ? undefined : edit.expected
        ]);
      }

      const echo = reference.echo();
      const brush = s.tools.brush();
      const view = s.editor.view()!;
      for (const path of brushFieldPaths) {
        const want = brushField(reference.brush, path);
        const shown = brushField(echo.brush, path);
        if (typeof want === 'number') {
          expect(brushField(brush, path) as number, `${context}\nbrush ${path}`).toBeCloseTo(want, 9);
          expect(brushField(view.brush, path) as number, `${context}\nview ${path}`).toBeCloseTo(shown as number, 9);
        } else {
          expect(brushField(brush, path), `${context}\nbrush ${path}`).toEqual(want);
          expect(brushField(view.brush, path), `${context}\nview ${path}`).toEqual(shown);
        }
      }

      if (reference.selection.preset === softRound) {
        expect(drawn(s).scattering.scatter, `${context}\ndrawn scatter`).toBe(reference.accepted);
        expect(view.values.scattering.scatter, `${context}\nshown scatter`).toBe(echo.scatter);
      } else {
        expect(brush.engine?.id, context).toBe('ribbon');
      }
    }

    for (const edit of edits) {
      if (edit.actual) {
        outcomes[edit.actual]!++;
      }
    }

    const failedDispatches = edits.filter((edit) => edit.actual === 'failed' && !edit.label.includes(' size ')).length;
    expect(failures).toBe(failedDispatches);
    expect(s.operatorErrors).toHaveBeenCalledTimes(failedDispatches);
    for (const upload of uploads.filter((item) => !item.done)) {
      upload.settle(ok(undefined));
    }
  }

  // Every kind of step occurred and every outcome; 60 runs give about 500 editor writes, 280 board writes, 150 preset
  // changes and 130 settled uploads.
  const counts = { ...stats, ...outcomes };
  expect(Object.values(counts).every((count) => count > 0), JSON.stringify(counts)).toBe(true);
}, 120_000);
