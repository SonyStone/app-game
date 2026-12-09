import { err, ok, type Result } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { engineError, type PaintError } from '../../shared/errors';
import { OperatorUnavailable } from '../operators';
import { createEditGate, type EditCommand } from './createEditGate';

function setup(overrides: {
  transformActive?: boolean;
  localUndoOpen?: boolean;
  selectionBusy?: boolean;
} = {}) {
  const send = vi.fn<(command: EditCommand) => void>();
  const importFile = vi.fn<(file: Blob) => Promise<Result<void, PaintError>>>(async () => ok(undefined));
  const cancelSelection = vi.fn();
  const cancelTransform = vi.fn(async () => {});
  const cancelLocalUndo = vi.fn(async () => {});
  const recordCommand = vi.fn();
  const operate = vi.fn(async () => ({ status: 'committed' as const }));

  const gate = createEditGate({
    engine: { send, importFile, operate },
    selection: { isBusy: () => overrides.selectionBusy ?? false, cancel: cancelSelection },
    transform: { active: () => overrides.transformActive ?? false, cancel: cancelTransform },
    localUndo: { open: () => overrides.localUndoOpen ?? false, cancel: cancelLocalUndo },
    recorder: { command: recordCommand }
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
      status: 'rolled-back', reason: 'Local Undo canceled.'
    });
    expect(cancelLocalUndo).toHaveBeenCalledTimes(1);
    expect(operate).not.toHaveBeenCalled();
  });

  it('cancels an active transform on undo, blocks mutating edits, and allows view/export commands', async () => {
    const { gate, send, operate, cancelTransform } = setup({ transformActive: true });

    await expect(gate.operate({ id: 'history.undo' }, 'undo')).resolves.toEqual({
      status: 'rolled-back', reason: 'Transform canceled.'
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
