// @vitest-environment jsdom
import type { StateEvent } from '@app-game/paint-core/protocol';
import { render } from '@solidjs/web';
import { ok } from 'neverthrow';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createLocalUndo } from './createLocalUndo';
import type { LocalUndoCommand, LocalUndoReply } from './localUndoEdit';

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
  await settle();
  expect(sent()).toEqual([{ type: 'lasso', points: expect.any(Array), mode: 'add', depth: 1 }]);
  expect(localUndo.open()).toBe(true);
  expect(localUndo.shown()).toMatchObject({ depth: 1, count: 3 });

  // A depth change sends only its latest value; the next session starts at depth 1 again.
  localUndo.setDepth(2);
  localUndo.setDepth(3);
  await settle();
  expect(sent().at(-1)).toEqual({ type: 'depth', depth: 3 });
  setActive(false);
  await settle();
  expect(sent().at(-1)).toEqual({ type: 'apply' });
  expect(localUndo.open()).toBe(false);
  expect(localUndo.depth()).toBe(1);
});

it('ends the session without changes when the document changes, and cancels on request', async () => {
  const { localUndo, sent, setRevision } = mount(6);
  localUndo.update({ mode: 'tap' });
  localUndo.canvasAction.run({ x: 5, y: 5 }, contact);
  await settle();
  expect(localUndo.open()).toBe(true);

  // The engine replied for revision 7; the report of that earlier change may arrive later.
  setRevision(7);
  await settle();
  expect(localUndo.open()).toBe(true);

  setRevision(8);
  await settle();
  expect(localUndo.open()).toBe(false);
  expect(sent().at(-1)).toEqual({ type: 'cancel' });

  localUndo.canvasAction.run({ x: 5, y: 5 }, contact);
  await settle();
  await localUndo.cancel();
  expect(sent().at(-1)).toEqual({ type: 'cancel' });
  expect(localUndo.shown()).toBeUndefined();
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

it('closes the UI when the engine transaction ends or is replaced without a revision change', async () => {
  const { localUndo, sent, setTransaction } = mount(7);
  localUndo.update({ mode: 'tap' });
  localUndo.canvasAction.run({ x: 5, y: 5 }, contact);
  await settle();
  expect(localUndo.open()).toBe(true);
  expect(localUndo.shown()).toBeDefined();
  const countAfterOpen = sent().length;

  // Engine rolls back the preview without bumping revision.
  setTransaction(undefined);
  await settle();
  expect(localUndo.open()).toBe(false);
  expect(localUndo.shown()).toBeUndefined();
  expect(sent()).toHaveLength(countAfterOpen);

  // Opening a new session and replacing its edit transaction directly also closes it without sending cancel.
  localUndo.canvasAction.run({ x: 8, y: 8 }, contact);
  await settle();
  expect(localUndo.open()).toBe(true);
  expect(localUndo.shown()).toBeDefined();
  const countAfterReopen = sent().length;

  setTransaction({ opId: 99, kind: 'stroke' });
  await settle();
  expect(localUndo.open()).toBe(false);
  expect(localUndo.shown()).toBeUndefined();
  expect(sent()).toHaveLength(countAfterReopen);
});

/**
 * Mounts a local undo whose engine replies to every marking command with a region of three steps at document revision
 * 7, while the editor has heard of `revision` so far.
 */
function mount(revision = 7) {
  const [active, setActive] = createSignal(true);
  const [documentRevision, setRevision] = createSignal(revision);
  const [transaction, setTransaction] = createSignal<StateEvent['transaction']>(undefined, {
    equals: (a, b) => a === b || (!!a && !!b && a.opId === b.opId && a.kind === b.kind)
  });
  let nextOpId = 1;
  const commands: LocalUndoCommand[] = [];
  const run = vi.fn(async (command: { command: unknown }) => {
    const sent = command.command as LocalUndoCommand;
    commands.push(sent);
    if (sent.type === 'apply' || sent.type === 'cancel') {
      setTransaction(undefined);
      return ok(undefined);
    }

    if (transaction()?.kind !== 'edit') {
      setTransaction({ opId: nextOpId++, kind: 'edit' });
    }

    const reply: LocalUndoReply = {
      kind: 'region',
      depth: sent.type === 'depth' ? sent.depth : 1,
      count: 3,
      outline: undefined,
      revision: 7
    };
    return ok(reply);
  });
  let localUndo!: ReturnType<typeof createLocalUndo>;
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => {
    localUndo = createLocalUndo({
      active,
      run,
      canStart: () => true,
      revision: documentRevision,
      transaction,
      onError: () => {}
    });
    return <div />;
  }, host);
  flush();
  return { localUndo, sent: () => commands, setActive, setRevision, setTransaction };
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
