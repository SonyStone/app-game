import {
  createOperationCommand, documentOperationDefinition, documentOperations,
  type DocumentOperation, type OperationSettlement
} from '@app-game/paint-core/operations/document';
import {
  canTapHistory, commandModalOperation, modalEditPolicy, type ActiveModal, type ModalEditDecision, type ModalOperation
} from '@app-game/paint-core/operations/modal';
import type { Result } from 'neverthrow';
import { untrack } from 'solid-js';
import type { PaintError } from '../../shared/errors';
import type { PaintEngine } from '../engine';
import { OperatorUnavailable, settleEdit } from '../operators';
import type { createInputRecorder } from '../recording';
import type { Selection } from '../selection';

/**
 * Coordinates document-mutating commands through the session's active modal guards and input recorder.
 *
 * Commands with concrete targets are recorded before guard checks. Pixel edits capture and record their target after
 * pending preview finishes settle. Undo closes a Local Undo or Transform preview when one opened. An edit of the drawing,
 * such as a new layer, applies an open transform first, as choosing another tool does.
 */
export function createEditGate(options: {
  engine: Pick<PaintEngine, 'operate' | 'runEdit'> & { send: (command: EditCommand) => void; session: () => object | undefined };
  selection: Pick<Selection, 'cancel' | 'action'>;
  transform: { cancel: FinishModal; end: FinishModal };
  localUndo: { cancel: FinishModal };
  active: () => ReadonlySet<ActiveModal>;
  finishes: ModalFinishes;
  recorder: Pick<ReturnType<typeof createInputRecorder>, 'command'>;
}) {
  const { active } = options;
  return {
    edit,
    operate,
    selectionAction,
    runEdit,
    active,
    /** Applies the same history admission rules to taps in every layout. */
    canTapHistory(fingers: 2 | 3, hasStep: boolean) {
      const operation = fingers === 2 ? documentOperations.undo : documentOperations.redo;
      return canTapHistory(operation, active(), hasStep || (fingers === 2 && !!options.finishes.pending()));
    }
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
  function applyEdit<Command extends EditCommand, Outcome>(command: Command, send: (command: Command) => Outcome) {
    options.recorder.command(command);
    const operation = commandModalOperation(command.type);
    return waitsForFinish(operation) && options.finishes.pending() ? dispatchAfterFinish() : dispatch();

    async function dispatchAfterFinish() {
      let pending: Promise<void> | undefined;
      while ((pending = options.finishes.pending())) {
        await pending;
      }

      return await dispatch();
    }

    function dispatch() {
      const decision = modalEditPolicy(operation, untrack(active));
      if (decision.action !== 'allow') {
        return new OperatorUnavailable(decision.reason, 'modal');
      }

      if (decision.cancelSelectionGesture) {
        options.selection.cancel();
      }

      return send(command);
    }
  }

  /** Runs a user-triggered module edit through the same gate as other document operations. */
  async function runEdit(command: Extract<EditCommand, { type: 'edit' }>, requestId: string = crypto.randomUUID()) {
    if (appliesTransform(commandModalOperation(command.type))) {
      await options.transform.end();
    }

    const result = await applyEdit({ ...command, requestId }, options.engine.runEdit);
    return result instanceof OperatorUnavailable
      ? { status: 'refused', code: result.code, reason: result.message } as const
      : settleEdit(result);
  }

  /**
   * Arbitrates a correlated document operation before posting it. Undo waits for modal cancellation to settle.
   * An operation triggered immediately after Undo waits for the in-flight cancellation before entering the worker.
   */
  function operate(operation: DocumentOperation, requestId: string): Promise<OperationSettlement> {
    const command = recordOperation(operation, requestId);
    return runOperation(documentOperationDefinition(operation), requestId, () => options.engine.operate(command));
  }

  /** Reads the selected pixels' target and layer revision after pending preview finishes settle. */
  function selectionAction(kind: Parameters<Selection['action']>[0], requestId: string): Promise<OperationSettlement> {
    return runOperation(documentOperations.selectionPixels, requestId, () => options.selection.action(kind, (params) => {
      const command = recordOperation({ id: documentOperations.selectionPixels.id, params }, requestId);
      return options.engine.operate(command);
    }));
  }

  function recordOperation(operation: DocumentOperation, requestId: string) {
    const command = createOperationCommand(operation, requestId);
    options.recorder.command(command);
    return command;
  }

  async function runOperation(
    definition: ModalOperation, requestId: string, send: () => Promise<OperationSettlement>
  ): Promise<OperationSettlement> {
    if (appliesTransform(definition)) {
      await options.transform.end();
    }

    if (waitsForFinish(definition)) {
      let pending: Promise<void> | undefined;
      while ((pending = options.finishes.pending())) {
        await pending;
      }
    }

    const decision = modalEditPolicy(definition, untrack(active));
    if (decision.action === 'refuse') {
      return { status: 'refused', code: 'modal', reason: decision.reason };
    }

    if (decision.action === 'cancel') {
      return options.finishes.track(cancelOrUndo(decision, requestId, send));
    }

    if (decision.cancelSelectionGesture) {
      options.selection.cancel();
    }

    return send();
  }

  /** Whether an open transform is applied ahead of the operation; one that fails to apply reports why and closes. */
  function appliesTransform({ modal }: ModalOperation) {
    return (modal === 'edit' || modal === 'selection') && untrack(active).has('transform');
  }

  /** Undo still has work to do when an opening preview never acquired a transaction. */
  async function cancelOrUndo(
    decision: Extract<ModalEditDecision, { action: 'cancel' }>, requestId: string,
    undo: () => Promise<OperationSettlement>
  ) {
    const engine = untrack(options.engine.session);
    const { modal, reason } = decision;
    const reply = await options[modal].cancel(requestId);
    if (reply === undefined && engine === untrack(options.engine.session)) {
      return undo();
    }

    return settleEdit(reply, { status: 'rolled-back', reason, canceledModal: true }, 'not-started');
  }

}

function waitsForFinish({ modal }: ModalOperation) {
  return modal !== 'view';
}

/** Fences commands behind the controllers' Apply and Cancel requests, even after their overlays close. */
export function createModalFinishes() {
  let closing: Promise<void> | undefined;
  return {
    pending: () => closing,
    track<T>(finish: Promise<T>): Promise<T> {
      const pending = Promise.allSettled(closing ? [closing, finish] : [finish]).then(() => {
        if (closing === pending) {
          closing = undefined;
        }
      });
      closing = pending;
      return finish;
    }
  };
}

type ModalFinishes = ReturnType<typeof createModalFinishes>;

/** Raw commands gated ahead of engine submission. Correlated operations use `operate`. */
export type EditCommand = Exclude<Parameters<PaintEngine['send']>[0], { type: 'operation' }>;

/** The session's gated edit commands; see {@link createEditGate}. */
export type EditGate = ReturnType<typeof createEditGate>;

type FinishModal = (requestId?: string) => Promise<void | (Result<unknown, PaintError> & { settlement?: OperationSettlement })>;
