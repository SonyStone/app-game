import { settleOperationFailure, type OperationSettlement } from '@app-game/paint-core/operations/document';
import type { Result } from 'neverthrow';
import type { PaintError } from '../../shared/errors';

/** An existing controller guard declined a local action before it could run. */
export class OperatorUnavailable {
  constructor(
    readonly message: string,
    readonly code: Extract<OperationSettlement, { status: 'refused' }>['code'] = 'disabled'
  ) {}
}

/** Adapts a controller's correlated engine reply for the dispatcher. */
export async function settleEdit(
  reply: EditReply | Promise<EditReply>,
  success?: OperationSettlement,
  failure: 'not-started' | 'rolled-back' = 'rolled-back'
): Promise<OperationSettlement> {
  const result = await reply;
  if (!result) {
    return { status: 'noop', reason: 'There was no edit to apply.' };
  }

  if ('status' in result) {
    return result;
  }

  if (result.isOk()) {
    if (success && (!result.settlement || result.settlement.status === 'committed' ||
      (success.status === 'rolled-back' && success.canceledModal && result.settlement.status === 'rolled-back'))) {
      return success;
    }

    return result.settlement ?? { status: 'committed' };
  }

  const { error } = result;
  const unconfirmed = error.kind === 'engine' && (error.code === 'timeout' || error.code === 'disconnected');
  return settleOperationFailure(error.message, unconfirmed ? 'unconfirmed' : failure);
}

type ModuleReply = Result<unknown, PaintError> & { settlement?: OperationSettlement };
type EditReply = ModuleReply | OperationSettlement | void;
