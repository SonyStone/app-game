import {
  documentOperations, modalEditPolicy,
  type DocumentOperation, type OperationCommand, type OperationSettlement
} from '@app-game/paint-core/operations/document';
import type { Result } from 'neverthrow';
import { latest } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import type { PaintEngine } from '../engine';
import { OperatorUnavailable } from '../operators';
import type { createInputRecorder } from '../recording';
import { guardEdits, type Selection } from '../selection';

/**
 * Coordinates document-mutating commands through the session's active modal guards and input recorder.
 *
 * Every command is recorded before guard checks. Undo closes a Local Undo or Transform preview and preserves the
 * history stack. Other document edits wait for the user to close Transform or for a selection edit to finish.
 */
export function createEditGate(options: {
  engine: Pick<PaintEngine, 'send' | 'importFile' | 'operate'>;
  selection: Pick<Selection, 'isBusy' | 'cancel'>;
  transform: { active: () => boolean; cancel: CancelModal };
  localUndo: { open: () => boolean; cancel: CancelModal };
  recorder: Pick<ReturnType<typeof createInputRecorder>, 'command'>;
}) {
  const selectionGuard = guardEdits(options.selection);
  let closing: Promise<OperationSettlement> | undefined;

  return {
    edit,
    applyEdit,
    operate,
    importFile,
    /** Redoes the latest undone document step. */
    redo: () => edit({ type: 'redo' })
  };

  /**
   * Sends a document or view command through session guards. Returns an {@link OperatorUnavailable} refusal when a
   * transform or in-flight selection edit blocks the command.
   */
  function edit(command: EditCommand) {
    return applyEdit(command, options.engine.send);
  }

  /**
   * Shares recording, modal cancellation, and selection busy guards between posted edits and async engine operations
   * that await a reply.
   */
  function applyEdit<Outcome>(command: EditCommand, send: (command: EditCommand) => Outcome) {
    options.recorder.command(command);
    const decision = arbitrate(command.type);
    if (decision instanceof OperatorUnavailable) {
      return decision;
    }

    if (decision) {
      void closeModal(decision);
      return;
    }

    return send(command);
  }

  /**
   * Arbitrates a correlated document operation before posting it. Undo waits for modal cancellation to settle.
   * An operation triggered immediately after Undo waits for the in-flight cancellation before entering the worker.
   */
  async function operate(operation: DocumentOperation, requestId: string): Promise<OperationSettlement> {
    const command: OperationCommand = { type: 'operation', operation, requestId };
    options.recorder.command(command);
    while (closing) {
      await closing;
    }

    const decision = arbitrate(operation.id === documentOperations.undo.id ? 'undo' : 'layer');
    if (decision instanceof OperatorUnavailable) {
      return { status: 'refused', reason: decision.message };
    }

    return decision ? closeModal(decision, requestId) : options.engine.operate(command);
  }

  function arbitrate(type: EditCommand['type']) {
    const modal = modalEditPolicy(type, {
      localUndo: latest(options.localUndo.open),
      transform: latest(options.transform.active)
    });
    if (modal.action === 'cancel') {
      return { cancel: options[modal.modal].cancel, reason: modal.reason };
    }

    if (modal.action === 'refuse') {
      return new OperatorUnavailable(modal.reason);
    }

    const refusal = selectionGuard(type);
    return refusal ? new OperatorUnavailable(refusal) : undefined;
  }

  async function closeModal({ cancel, reason }: { cancel: CancelModal; reason: string }, requestId?: string) {
    const pending = cancel(requestId).then((result): OperationSettlement => {
      if (result?.isErr()) {
        const { error } = result;
        const uncertain = error.kind === 'engine' && (error.code === 'timeout' || error.code === 'disconnected');
        return { status: uncertain ? 'accepted' : 'refused', reason: error.message };
      }

      return { status: 'rolled-back', reason };
    });
    closing = pending;
    try {
      return await pending;
    } finally {
      if (closing === pending) {
        closing = undefined;
      }
    }
  }

  /**
   * Imports a drawing file through the edit gate, throwing on engine rejection so operator callers observe the error.
   */
  function importFile(file: Blob) {
    return applyEdit({ type: 'import', file }, async () => {
      const imported = await options.engine.importFile(file);
      if (imported.isErr()) {
        throw new Error(imported.error.message, { cause: imported.error });
      }
    });
  }
}

/** Commands accepted by `PaintEngine.send`. */
export type EditCommand = Parameters<PaintEngine['send']>[0];

/** The session's gated edit commands; see {@link createEditGate}. */
export type EditGate = ReturnType<typeof createEditGate>;

type CancelModal = (requestId?: string) => Promise<void | Result<unknown, PaintError>>;
