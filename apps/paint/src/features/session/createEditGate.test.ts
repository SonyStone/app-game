import { err, ok, type Result } from 'neverthrow';
import type { ActiveModal } from '@app-game/paint-core/operations/modal';
import { createRoot } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import { engineError, type PaintError } from '../../shared/errors';
import { OperatorUnavailable } from '../operators';
import { createTransform } from '../transform';
import { createEditGate, createModalFinishes, type EditCommand } from './createEditGate';

function setup(overrides: {
  transformActive?: boolean;
  localUndoOpen?: boolean;
  selectionBusy?: boolean;
  transform?: Parameters<typeof createEditGate>[0]['transform'];
  finishes?: ReturnType<typeof createModalFinishes>;
  active?: () => ReadonlySet<ActiveModal>;
} = {}) {
  const send = vi.fn<(command: EditCommand) => void>();
  const importFile = vi.fn<(file: Blob) => Promise<Result<void, PaintError>>>(async () => ok(undefined));
  const cancelSelection = vi.fn();
  const cancelTransform = vi.fn<Parameters<typeof createEditGate>[0]['transform']['cancel']>(async () => ok(undefined));
  const cancelLocalUndo = vi.fn<Parameters<typeof createEditGate>[0]['localUndo']['cancel']>(async () => ok(undefined));
  const recordCommand = vi.fn();
  const operate = vi.fn(async () => ({ status: 'committed' as const }));

  const gate = createEditGate({
    engine: { send, importFile, operate },
    selection: { cancel: cancelSelection },
    transform: overrides.transform ?? { cancel: cancelTransform },
    localUndo: { cancel: cancelLocalUndo },
    active: overrides.active ?? (() => {
      const result = new Set<ActiveModal>();
      if (overrides.transformActive) {
        result.add('transform');
      }
      if (overrides.localUndoOpen) {
        result.add('localUndo');
      }
      if (overrides.selectionBusy) {
        result.add('selectionEdit');
      }
      return result;
    }),
    recorder: { command: recordCommand },
    finishes: overrides.finishes ?? createModalFinishes()
  });

  return { gate, send, operate, importFile, cancelSelection, cancelTransform, cancelLocalUndo, recordCommand };
}

describe('createEditGate', () => {
  it('records and forwards a correlated Undo to the engine', async () => {
    const { gate, operate, recordCommand } = setup();
    const command = { type: 'operation', requestId: 'undo', operation: { id: 'history.undo' } };

    await expect(gate.operate({ id: 'history.undo' }, 'undo')).resolves.toEqual({ status: 'committed' });
    expect(recordCommand).toHaveBeenCalledWith(command);
    expect(operate).toHaveBeenCalledWith(command);
  });

  it('intercepts undo to cancel an open local-undo session before forwarding', async () => {
    const { gate, operate, cancelLocalUndo } = setup({ localUndoOpen: true });

    await expect(gate.operate({ id: 'history.undo' }, 'undo')).resolves.toEqual({
      status: 'rolled-back', reason: 'Local Undo canceled.', canceledModal: true
    });
    expect(cancelLocalUndo).toHaveBeenCalledTimes(1);
    expect(operate).not.toHaveBeenCalled();
  });

  it('cancels an active transform on undo, blocks mutating edits, and allows view/export commands', async () => {
    const { gate, send, operate, cancelTransform } = setup({ transformActive: true });

    await expect(gate.operate({ id: 'history.undo' }, 'undo')).resolves.toEqual({
      status: 'rolled-back', reason: 'Transform canceled.', canceledModal: true
    });
    expect(cancelTransform).toHaveBeenCalledTimes(1);
    expect(operate).not.toHaveBeenCalled();

    const blocked = gate.redo();
    expect(blocked).toBeInstanceOf(OperatorUnavailable);
    expect((blocked as OperatorUnavailable).message).toContain('transform');
    expect(send).not.toHaveBeenCalled();

    const allowed = gate.edit({ type: 'png' });
    expect(allowed).toBeUndefined();
    expect(send).toHaveBeenCalledWith({ type: 'png' });
  });

  it('reports no-op when Local Undo had no preview to cancel', async () => {
    const { gate, cancelLocalUndo, operate } = setup({ localUndoOpen: true });
    cancelLocalUndo.mockResolvedValueOnce(undefined);
    await expect(gate.operate({ id: 'history.undo' }, 'undo')).resolves.toMatchObject({ status: 'noop' });
    expect(operate).not.toHaveBeenCalled();
  });

  it('posts Undo after a real transform controller finishes its queued Apply', async () => {
    const finishes = createModalFinishes();
    let completeApply!: (result: Result<unknown, PaintError>) => void;
    const applied = new Promise<Result<unknown, PaintError>>((resolve) => { completeApply = resolve; });
    const run = vi.fn<Parameters<typeof createTransform>[0]['run']>()
      .mockResolvedValueOnce(ok({ bounds: { left: 0, top: 0, right: 1, bottom: 1 } }))
      .mockResolvedValueOnce(ok(undefined))
      .mockReturnValueOnce(applied);
    const { dispose, transform } = createRoot((dispose) => ({
      dispose, transform: createTransform({ run, canStart: () => true, onError: vi.fn(), trackFinish: finishes.track })
    }));

    try {
      const { gate, operate } = setup({
        active: () => new Set(transform.active() ? ['transform'] : []),
        transform: { cancel: transform.cancelAndWait }, finishes
      });
      await transform.start();
      transform.rotate();
      const ending = transform.end();
      const undo = gate.operate({ id: 'history.undo' }, 'after-apply');
      await vi.waitFor(() => expect(run.mock.calls.map(([command]) => command.command)).toMatchObject([
        { phase: 'begin' }, { phase: 'update' }, { phase: 'end' }
      ]));
      expect(operate).not.toHaveBeenCalled();
      completeApply(ok(undefined));
      await ending;
      await expect(undo).resolves.toMatchObject({ status: 'committed' });
      expect(operate).toHaveBeenCalledOnce();
    } finally {
      dispose();
    }
  });

  it('blocks disallowed edits while selection is busy and cancels selection gesture on recover', () => {
    const busy = setup({ selectionBusy: true });
    const refused = busy.gate.edit({ type: 'undo' });
    expect(refused).toBeInstanceOf(OperatorUnavailable);
    expect(busy.send).not.toHaveBeenCalled();

    const idle = setup({ selectionBusy: false });
    idle.gate.edit({ type: 'recover' });
    expect(idle.cancelSelection).toHaveBeenCalledTimes(1);
    expect(idle.send).toHaveBeenCalledWith({ type: 'recover' });
  });

  it('routes importFile through the gate and throws on engine failure', async () => {
    const { gate, importFile, cancelSelection } = setup();
    const blob = new Blob(['test']);

    await gate.importFile(blob);
    expect(cancelSelection).toHaveBeenCalledTimes(1);
    expect(importFile).toHaveBeenCalledWith(blob);

    importFile.mockResolvedValueOnce(err(engineError('failed', 'Invalid drawing file.')));
    await expect(gate.importFile(blob)).rejects.toThrow('Invalid drawing file.');

    const blocked = setup({ transformActive: true });
    const refusal = blocked.gate.importFile(blob);
    expect(refusal).toBeInstanceOf(OperatorUnavailable);
    expect(blocked.importFile).not.toHaveBeenCalled();
  });
});
