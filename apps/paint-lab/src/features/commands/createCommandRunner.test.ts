import type { PaintSession } from '@app-game/paint/features/session';
import { documentOperations, type OperationOutcome } from '@app-game/paint-core/operations/document';
import { expect, it, vi } from 'vitest';
import { createCommandRunner } from './createCommandRunner';

it('waits for each Redo settlement before sending the next history or layer command', async () => {
  const first = pendingOutcome();
  const second = pendingOutcome();
  const added = { status: 'committed', requestId: 'add' } as const;
  const dispatch = vi.fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(added);
  const runner = createCommandRunner({
    session: { tools: {}, document: {}, canvas: {}, commands: { operators: { dispatch } } } as unknown as PaintSession,
    context: () => ({ presets: [], layers: [] }),
    ui: { pickFile: vi.fn(), openAbr: vi.fn(), showHelp: vi.fn(), setHand: vi.fn(), rememberColor: vi.fn() }
  });

  const outcomes = runner.run([{ type: 'history', action: 'redo', count: 2 }, { type: 'layer', action: 'add' }]);
  expect(dispatch.mock.calls.map(([id]) => id)).toEqual([documentOperations.redo.id]);

  const redone = { status: 'committed', requestId: 'redo-1' } as const;
  first.resolve(redone);
  await vi.waitFor(() => expect(dispatch.mock.calls.map(([id]) => id)).toEqual([
    documentOperations.redo.id, documentOperations.redo.id
  ]));

  const exhausted = { status: 'noop', reason: 'Nothing to redo.', requestId: 'redo-2' } as const;
  second.resolve(exhausted);
  expect(await outcomes).toMatchObject([
    { ok: true, operations: [redone, exhausted] },
    { ok: true, operations: [added] }
  ]);
  expect(dispatch.mock.calls.at(-1)).toEqual([documentOperations.layer.id, { type: 'add' }, { source: 'lab' }]);
});

it('shows synchronous zoom and fullscreen refusals in the command result', async () => {
  const zoom = { status: 'refused', code: 'invalid-params', requestId: 'zoom', reason: 'Zoom must be positive.' } as const;
  const fullscreen = { status: 'refused', code: 'disabled', requestId: 'fullscreen', reason: 'Full screen is busy.' } as const;
  const dispatch = vi.fn().mockReturnValueOnce(zoom).mockReturnValueOnce(fullscreen);
  const runner = createCommandRunner({
    session: {
      tools: {}, document: {},
      canvas: { camera: { current: () => ({ zoom: 1 }) } },
      host: { fullscreen: { shown: true } },
      commands: { operators: { dispatch } }
    } as unknown as PaintSession,
    context: () => ({ presets: [], layers: [] }),
    ui: { pickFile: vi.fn(), openAbr: vi.fn(), showHelp: vi.fn(), setHand: vi.fn(), rememberColor: vi.fn() }
  });

  vi.stubGlobal('document', { fullscreenEnabled: true });
  try {
    expect(await runner.run([{ type: 'zoom', percent: 0 }, { type: 'view', action: 'fullscreen' }])).toEqual([
      { ok: false, message: zoom.reason, operations: [zoom] },
      { ok: false, message: fullscreen.reason, operations: [fullscreen] }
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

function pendingOutcome() {
  let resolve!: (outcome: OperationOutcome) => void;
  const promise = new Promise<OperationOutcome>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
