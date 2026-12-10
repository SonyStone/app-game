// @vitest-environment jsdom
import { createBrushResources } from '@app-game/abr-paint/resources';
import { createMemoryStorage } from '@app-game/paint-core/composition/memoryStorage';
import { createDocument, TILE_BYTES } from '@app-game/paint-core/document';
import { createPaintRuntime } from '@app-game/paint-core/paintRuntime';
import { encodeRecordedPaintInput, type EditReceipt, type PaintEvent, type PaintRuntimeCommand } from '@app-game/paint-core/protocol';
import { render } from '@solidjs/web';
import { err, ok } from 'neverthrow';
import * as solid from 'solid-js';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createRendererDouble } from '../../../../../packages/paint-core/tests/fixtures/rendererDouble';
import { engineError } from '../../shared/errors';
import { createLocalUndo } from './createLocalUndo';
import { localUndoEdit, type LocalUndoCommand, type LocalUndoReply } from './localUndoEdit';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  localStorage.clear();
});

const contact = { pressure: 1, altKey: false, shiftKey: false };

it('marks a lasso region, shows the reply, and applies the session when another tool is chosen', async () => {
  const { localUndo, sent, setActive } = mount();
  localUndo.update({ mode: 'lasso' });
  localUndo.canvasAction.run({ x: 0, y: 0 }, { ...contact, shiftKey: true });
  localUndo.canvasAction.move!({ x: 10, y: 0 }, contact);
  localUndo.canvasAction.move!({ x: 10, y: 10 }, contact);
  flush();
  expect(localUndo.gesture()).toMatchObject({ kind: 'lasso', mode: 'add' });
  localUndo.canvasAction.end!(false);
  expect(localUndo.isOpen()).toBe(true);
  await settle();
  expect(sent()).toEqual([{ type: 'lasso', points: expect.any(Array), mode: 'add', depth: 1 }]);
  expect(localUndo.open()).toBe(true);
  expect(localUndo.shown()).toMatchObject({ depth: 1, count: 3 });

  // A depth change sends only its latest value; the next session starts at depth 1 again.
  localUndo.setDepth(2);
  localUndo.setDepth(3);
  expect(localUndo.depth()).toBe(3);
  await settle();
  expect(sent().at(-1)).toEqual({ type: 'depth', depth: 3 });
  setActive(false);
  await settle();
  expect(sent().at(-1)).toEqual({ type: 'apply' });
  expect(localUndo.open()).toBe(false);
  expect(localUndo.depth()).toBe(1);
});

it('sends a brush stroke in parts that continue each other, erasing with Alt', async () => {
  const { localUndo, sent } = mount();
  localUndo.canvasAction.run({ x: 0, y: 0 }, { ...contact, altKey: true, pressure: 0.5 });
  localUndo.canvasAction.move!({ x: 4, y: 0 }, contact);
  await new Promise((resolve) => requestAnimationFrame(resolve));
  localUndo.canvasAction.move!({ x: 8, y: 0 }, contact);
  localUndo.canvasAction.end!(false);
  await settle();
  const strokes = sent().filter((command) => command.type === 'brush');
  expect(strokes.map(({ points }) => points.map(({ x }) => x))).toEqual([[0, 4], [4, 8]]);
  expect(strokes[0]).toMatchObject({ erase: true, hardness: 0.5, depth: 1 });
  expect(strokes[0]!.points[0]!.radius).toBe(20);
  expect(localUndo.gesture()).toBeUndefined();
});

it('appends 2,000 brush points without snapshotting the growing trail', async () => {
  const { localUndo, sent } = mount();
  const { canvasAction } = localUndo;
  canvasAction.run({ x: 0, y: 0 }, contact);
  const first = localUndo.gesture();
  const snapshots = vi.spyOn(solid, 'snapshot');
  try {
    for (let x = 1; x < 2_000; x++) {
      canvasAction.move({ x, y: 0 }, contact);
    }

    // One read of the fixed-size brush settings per move. The gesture and shown outline are never visited.
    expect(snapshots.mock.calls.length).toBeLessThanOrEqual(1_999);
  } finally {
    snapshots.mockRestore();
  }

  expect(first?.points).toHaveLength(1);
  expect(localUndo.gesture()?.points).toHaveLength(2_000);
  canvasAction.end(false);
  await settle();
  const strokes = sent().filter((command) => command.type === 'brush');
  expect(strokes).toHaveLength(1);
  expect(strokes[0]?.points).toHaveLength(2_000);
});

it.each(['rolled-back', 'committed'] as const)('closes on a %s receipt with no state event', async (status) => {
  const { localUndo, tap, sent, complete } = mount();
  tap(5);
  await settle();
  expect(localUndo.open()).toBe(true);
  expect(localUndo.shown()).toBeDefined();

  complete(1, status);
  await settle();
  expect(localUndo.open()).toBe(false);
  expect(localUndo.shown()).toBeUndefined();
  expect(sent().map(({ type }) => type)).toEqual(['tap']);
});

it('drops a queued tap when a rollback arrives while the first reply is pending', async () => {
  const { localUndo, tap, sent, complete, holdNextReply } = mount();
  const release = holdNextReply();
  tap(5);
  await settle();
  tap(8);
  expect(sent()).toHaveLength(1);

  complete(1);
  release();
  await settle();
  expect(sent()).toHaveLength(1);
  expect(localUndo.open()).toBe(false);
  expect(localUndo.shown()).toBeUndefined();
});

it('uses real runtime acceptance to close a Local Undo preview before its caller processes the reply', async () => {
  const drawing = createDocument();
  drawing.commit([{ layerId: drawing.activeId, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }]);
  const host = document.body.appendChild(document.createElement('div'));
  const canvas = host.appendChild(document.createElement('canvas'));
  const onError = vi.fn();
  const accepted = vi.fn();
  const received = vi.fn();
  let localUndo!: ReturnType<typeof createLocalUndo>;
  let acceptPreview: ((opId: number) => void) | undefined;
  let reply: ((result: Extract<PaintEvent, { type: 'edited' }>['result']) => void) | undefined;
  let receipt: ((receipt: EditReceipt) => void) | undefined;
  let ready = false;
  let seq = 0;
  let replyOpId: number | undefined;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const runtime = createPaintRuntime({
    postEnvelope({ payload }) {
      if (payload.type === 'ready') {
        ready = true;
      } else if (payload.type === 'receipt' && 'receipt' in payload) {
        receipt?.(payload.receipt);
      } else if (payload.type === 'receipt' && payload.lifecycle.milestone === 'accepted' &&
          payload.lifecycle.preview && payload.lifecycle.requestId !== undefined) {
        accepted(payload.lifecycle.opId);
        acceptPreview?.(payload.lifecycle.opId);
      } else if (payload.type === 'edited') {
        replyOpId = payload.previewOpId;
        received(payload.result);
        reply?.(payload.result);
      }
    }
  }, () => {}, {
    document: () => drawing,
    renderer: async () => createRendererDouble(),
    storage: createMemoryStorage(),
    resources: createBrushResources,
    engines: {}, processors: {}, features: [], edits: [localUndoEdit],
    selectEngine: () => 'none', selectProcessor: () => 'none'
  });
  const send = (command: PaintRuntimeCommand) => runtime.receive(encodeRecordedPaintInput(command, 1, ++seq));
  const engineSession = {};
  dispose = render(() => {
    localUndo = createLocalUndo({
      active: () => true,
      canStart: () => true,
      engineSession: () => engineSession,
      onReceipt(listener) {
        receipt = listener;
        return () => { receipt = undefined; };
      },
      onError,
      async run(command, onPreviewAccepted) {
        acceptPreview = onPreviewAccepted;
        const result = await new Promise<Extract<PaintEvent, { type: 'edited' }>['result']>((resolve) => {
          reply = resolve;
          send({ ...command, requestId: 'local-undo' });
        });
        await held;
        return Object.assign(result.ok ? ok(result.value) : err(engineError('failed', result.error)), { previewOpId: replyOpId });
      }
    });
    return <div />;
  }, host);

  try {
    send({ type: 'init', canvas, size: { width: 64, height: 64 }, dpr: 1 });
    await vi.waitFor(() => expect(ready).toBe(true));
    localUndo.update({ mode: 'tap' });
    localUndo.canvasAction.run({ x: 5, y: 5 }, contact);
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    expect(accepted).toHaveBeenCalledExactlyOnceWith(replyOpId);
    expect(accepted.mock.invocationCallOrder[0]).toBeLessThan(received.mock.invocationCallOrder[0]!);
    flush();
    expect(localUndo.open()).toBe(true);

    send({ type: 'layer', action: { type: 'select', id: drawing.activeId } });
    await vi.waitFor(() => {
      flush();
      expect(localUndo.open()).toBe(false);
    });
    release();
    await settle();
    expect(localUndo.shown()).toBeUndefined();
    expect(onError).not.toHaveBeenCalled();
  } finally {
    release();
    await runtime.terminate();
  }
});

it('drops queued taps and late replies after closing a known preview', async () => {
  const { localUndo, tap, sent, complete, holdNextReply } = mount();
  tap(5);
  await settle();
  const release = holdNextReply();
  tap(8);
  await settle();
  tap(9);
  complete(1);
  await settle();
  expect(localUndo.open()).toBe(false);
  expect(localUndo.shown()).toBeUndefined();

  release();
  await settle();
  expect(sent().map((command) => 'point' in command ? command.point.x : command.type)).toEqual([5, 8]);
  expect(localUndo.shown()).toBeUndefined();
});

it('ignores receipts for older previews before and after the opening reply', async () => {
  const { localUndo, tap, complete, holdNextReply } = mount();
  tap(5);
  await settle();
  complete(1);
  await settle();

  const release = holdNextReply();
  tap(8);
  await settle();
  complete(1);
  release();
  await settle();
  complete(1, 'committed');
  await settle();
  expect(localUndo.open()).toBe(true);
  expect(localUndo.shown()).toBeDefined();

  complete(2);
  await settle();
  expect(localUndo.open()).toBe(false);
});

it.each([
  { finish: 'apply', deferFinishReceipt: false },
  { finish: 'cancel', deferFinishReceipt: true }
] as const)('runs queued taps before $finish and leaves the next session open', async ({ finish, deferFinishReceipt }) => {
  const { localUndo, tap, run, sent, publishFinishReceipt, holdNextReply } = mount(deferFinishReceipt);
  const release = holdNextReply();
  tap(5);
  await settle();
  tap(8);
  const finished = localUndo[finish]();
  flush();
  expect(localUndo.open()).toBe(false);

  tap(9);
  release();
  await finished;
  await settle();
  expect(sent().map(({ type }) => type)).toEqual(['tap', 'tap', finish, 'tap']);
  expect(run.mock.calls.map(([command]) => command.previewOpId)).toEqual([undefined, 1, 1, undefined]);

  publishFinishReceipt();
  await settle();
  expect(localUndo.open()).toBe(true);
  expect(localUndo.shown()).toBeDefined();
});

it('drops an old queued depth without taking the new session’s depth', async () => {
  const { localUndo, sent, complete, holdNextReply, lasso } = mount();
  const release = holdNextReply();
  lasso();
  await settle();
  localUndo.setDepth(2);
  complete(1);
  release();
  await settle();
  expect(sent().map(({ type }) => type)).toEqual(['lasso']);

  lasso();
  localUndo.setDepth(3);
  await settle();
  expect(sent().at(-1)).toEqual({ type: 'depth', depth: 3 });
  expect(localUndo.shown()).toMatchObject({ depth: 3 });
});

it('clears the old session when the engine is replaced at the same revision', async () => {
  const { localUndo, tap, replaceEngine } = mount();
  tap(5);
  await settle();
  replaceEngine();
  await settle();
  expect(localUndo.open()).toBe(false);
  expect(localUndo.shown()).toBeUndefined();
});

it('runs new marks after a finish request throws', async () => {
  const { localUndo, tap, run } = mount();
  tap(5);
  await settle();
  run.mockRejectedValueOnce(new Error('Finish failed.'));
  await expect(localUndo.apply()).rejects.toThrow('Finish failed.');

  tap(8);
  await settle();
  expect(run).toHaveBeenCalledTimes(3);
  expect(localUndo.shown()).toBeDefined();
});

/** Mounts Local Undo with RPC replies and independent receipts, without publishing any engine state. */
function mount(deferFinishReceipt = false) {
  const [active, setActive] = createSignal(true);
  const [engineSession, setEngineSession] = createSignal<object>({ mode: 'worker' });
  let nextOpId = 1;
  let activeOpId: number | undefined;
  let receive: ((receipt: EditReceipt) => void) | undefined;
  let heldReply: Promise<void> | undefined;
  let heldReceipt: EditReceipt | undefined;
  const commands: LocalUndoCommand[] = [];
  const run = vi.fn<Parameters<typeof createLocalUndo>[0]['run']>(async (command, acceptPreview) => {
    const sent = command.command as LocalUndoCommand;
    commands.push(sent);
    if (sent.type === 'apply' || sent.type === 'cancel') {
      const receipt = editReceipt(activeOpId!, sent.type === 'apply' ? 'committed' : 'rolled-back');
      activeOpId = undefined;
      if (deferFinishReceipt) {
        heldReceipt = receipt;
      } else {
        receive?.(receipt);
      }

      return ok(undefined);
    }

    if (activeOpId === undefined) {
      activeOpId = nextOpId++;
      acceptPreview(activeOpId);
    }
    const opId = activeOpId;
    const reply: LocalUndoReply = {
      kind: 'region',
      depth: sent.type === 'depth' ? sent.depth : 1,
      count: 3,
      outline: undefined,
      revision: 7
    };
    const hold = heldReply;
    heldReply = undefined;
    await hold;
    return Object.assign(ok(reply), { previewOpId: opId });
  });
  let localUndo!: ReturnType<typeof createLocalUndo>;
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => {
    localUndo = createLocalUndo({
      active,
      run,
      canStart: () => true,
      engineSession,
      onReceipt(listener) {
        receive = listener;
        return () => {
          receive = undefined;
        };
      },
      onError: () => {}
    });
    return <div />;
  }, host);
  flush();
  return {
    localUndo,
    run,
    sent: () => commands,
    setActive,
    replaceEngine: () => setEngineSession({ mode: 'main' }),
    complete,
    publishFinishReceipt() {
      if (heldReceipt) {
        receive?.(heldReceipt);
        heldReceipt = undefined;
      }
    },
    holdNextReply() {
      let release!: () => void;
      heldReply = new Promise<void>((resolve) => { release = resolve; });
      return release;
    },
    tap(x: number) {
      localUndo.update({ mode: 'tap' });
      localUndo.canvasAction.run({ x, y: 5 }, contact);
    },
    lasso() {
      localUndo.update({ mode: 'lasso' });
      localUndo.canvasAction.run({ x: 0, y: 0 }, contact);
      localUndo.canvasAction.move!({ x: 10, y: 0 }, contact);
      localUndo.canvasAction.move!({ x: 10, y: 10 }, contact);
      localUndo.canvasAction.end!(false);
    }
  };

  function complete(opId: number, status: EditReceipt['status'] = 'rolled-back') {
    if (activeOpId === opId) {
      activeOpId = undefined;
    }

    receive?.(editReceipt(opId, status));
  }
}

function editReceipt(opId: number, status: EditReceipt['status']): EditReceipt {
  return { opId, kind: 'edit', status, revision: 7, dirtyLayers: [] };
}

/** Lets queued commands and their replies run, then flushes Solid. */
async function settle() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }

  flush();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flush();
}
