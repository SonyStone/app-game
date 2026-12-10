import type { OperationSettlement } from '@app-game/paint-core/operations/document';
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
  reply: ModuleReply | undefined | Promise<ModuleReply | undefined>,
  success?: OperationSettlement
): Promise<OperationSettlement> {
  const result = await reply;
  if (!result) {
    return { status: 'noop', reason: 'There was no edit to apply.' };
  }

  if (result.isOk()) {
    if (success && result.settlement?.status !== 'noop') {
      return success;
    }

    if (result.settlement?.status === 'rolled-back') {
      return { status: 'noop', reason: result.settlement.reason };
    }

    return result.settlement ?? { status: 'committed' };
  }

  const { error } = result;
  if (error.kind === 'engine' && (error.code === 'timeout' || error.code === 'disconnected')) {
    return { status: 'accepted', reason: error.message };
  }

  return { status: 'rolled-back', reason: error.message };
}

type ModuleReply = Result<unknown, PaintError> & { settlement?: OperationSettlement };
