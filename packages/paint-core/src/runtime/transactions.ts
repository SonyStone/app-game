import { errorMessage } from '@app-game/solid-gpu/errors';
import {
  boundaryRefusal, interruptionPolicy, type EditInterrupt, type InterruptPolicy, type PreviewModal
} from '../operations/modalPolicy';
import { paintDebugEnabled } from '../paintDebugEnabled';
import type { EditReceipt } from '../protocol';
import type { createEditLifecycle } from './lifecycle';

/** An operation may own a preview until it completes or another command interrupts it. */
export type EditTransaction = {
  readonly opId: number;
  readonly kind: EditReceipt['kind'];
  readonly onInterrupt: InterruptPolicy;
  readonly requestId?: string;
  /** Captures the receipt at this boundary. Calling it again has no effect. */
  complete(status: EditReceipt['status'], dirtyLayers?: readonly string[], reason?: string, requestId?: string): void;
  /** Attaches dev-only metadata merged into the published receipt when `paintDebugEnabled` is active. */
  annotate?(fields: Partial<Pick<EditReceipt, 'stroke'>>): void;
  /** Releases the ID for a command that neither changed the document nor completed a transaction. */
  skip(): void;
};

type Interaction = {
  transaction: EditTransaction;
  owner?: string;
  modal?: PreviewModal;
  commit?: (reason: EditInterrupt) => void | Promise<void>;
  rollback: (reason: EditInterrupt) => void;
};

/** Owns the one active interaction and publishes completed receipts in operation order. */
export function createEditTransactions({ revision, replayingRecordedMutation, captureHash, lifecycle, onComplete, post }: {
  revision: () => number;
  /** Raw mutations in legacy tapes treat Transform and Local Undo as ordinary edit previews. */
  replayingRecordedMutation?: () => boolean;
  /** Captures the current versions synchronously and optionally returns deferred hash work. */
  captureHash?: () => (() => Promise<string>) | undefined;
  lifecycle?: ReturnType<typeof createEditLifecycle>;
  /** Observes the completed transaction before ordered or hashed receipt publication. */
  onComplete?: (receipt: EditReceipt) => void;
  post: (receipt: EditReceipt) => void;
}) {
  let active: Interaction | undefined;
  let lastId = 0;
  let nextReceipt = 1;
  const ready = new Map<number, EditReceipt | null>();
  const hashes = new Set<Promise<void>>();
  const openMilestones = new WeakMap<EditTransaction, NonNullable<ReturnType<NonNullable<typeof lifecycle>['start']>>>();

  return {
    start, run, activate, interrupt,
    lifecycle,
    /** The most recent allocated operation ID, including commands that skipped a receipt. */
    get lastOpId() {
      return lastId;
    },
    /** Resumes captured IDs after the isolated replay has loaded its baseline drawing. */
    restoreWatermark(opId: number) {
      lastId = opId;
      nextReceipt = opId + 1;
    },
    /** Only the activated transaction owns a worker preview. */
    get modal() {
      return active ? activeModal(active) : 'none';
    },
    /** The active interaction's identity, if one currently holds a preview. */
    get active(): { opId: number; kind: EditReceipt['kind'] } | undefined {
      return active ? { opId: active.transaction.opId, kind: active.transaction.kind } : undefined;
    },
    /** The current preview, scoped to its registered edit when an owner is supplied. */
    current(kind: EditTransaction['kind'], owner?: string) {
      return active?.transaction.kind === kind && (owner === undefined || active.owner === owner)
        ? active.transaction : undefined;
    },
    /** Diagnostic fence for hashes already captured, even if an open interaction delays publication. */
    whenHashed
  };

  async function whenHashed() {
    await Promise.all(hashes);
    if (paintDebugEnabled && lastId - nextReceipt + 1 > ready.size + Number(active !== undefined)) {
      let missing = nextReceipt;
      while (ready.has(missing) || missing === active?.transaction.opId) {
        missing++;
      }

      throw new Error(`Edit transaction ${missing} did not complete or skip.`);
    }
  }

  function start(kind: EditTransaction['kind'], requestId?: string, onInterrupt: InterruptPolicy = 'commit'): EditTransaction {
    const opId = ++lastId;
    const milestones = lifecycle?.start(opId, kind, requestId);
    let settled = false;
    let extra: Partial<Pick<EditReceipt, 'stroke'>> | undefined;
    const transaction: EditTransaction = {
      opId, kind, onInterrupt, requestId,
      ...(paintDebugEnabled
        ? {
            annotate(fields: Partial<Pick<EditReceipt, 'stroke'>>) {
              extra = { ...extra, ...fields };
            }
          }
        : {}),
      complete(status, dirtyLayers = [], reason, completingRequestId = requestId) {
        if (settled) {
          return;
        }

        release();
        const receipt: EditReceipt = {
          opId, kind, status, revision: revision(), dirtyLayers,
          ...(reason === undefined ? {} : { reason }),
          ...(completingRequestId === undefined ? {} : { requestId: completingRequestId }),
          ...(paintDebugEnabled && extra ? extra : {})
        };
        onComplete?.(receipt);
        milestones?.accept(receipt.revision, false);
        milestones?.settle(receipt);
        let hash: (() => Promise<string>) | undefined;
        try {
          hash = captureHash?.();
        } catch {
          // Diagnostics can fail independently of the operation's already known outcome.
        }
        if (!hash) {
          publish(opId, receipt);
          return;
        }

        const pending = Promise.resolve().then(hash).then(
          (documentHash) => {
            milestones?.hashed(documentHash);
            publish(opId, { ...receipt, documentHash });
          },
          () => publish(opId, receipt)
        ).finally(() => hashes.delete(pending));
        hashes.add(pending);
      },
      skip() {
        if (!settled) {
          release();
          publish(opId, null);
        }
      }
    };
    if (milestones) {
      openMilestones.set(transaction, milestones);
    }
    return transaction;

    function release() {
      settled = true;
      if (active?.transaction === transaction) {
        active = undefined;
      }
    }
  }

  /** Reports a command's rejection even when the error is also returned over RPC. */
  async function run<T>(kind: EditTransaction['kind'], action: (op: EditTransaction) => T | Promise<T>,
    requestId?: string, onInterrupt?: InterruptPolicy) {
    const op = start(kind, requestId, onInterrupt);
    try {
      const result = await action(op);
      if (active?.transaction !== op) {
        op.complete('committed');
      }
      return result;
    } catch (error) {
      op.complete('rejected', [], errorMessage(error));
      throw error;
    }
  }

  /** Installs a preview, optionally replacing a predecessor the caller is about to complete. */
  function activate(
    transaction: EditTransaction, interaction: Omit<Interaction, 'transaction'>, requestId?: string, replaces?: EditTransaction
  ) {
    if (active && active.transaction !== replaces) {
      throw new Error(`Transaction ${active.transaction.opId} is still active.`);
    }
    active = { transaction, ...interaction };
    openMilestones.get(transaction)?.accept(revision(), true, requestId);
  }

  function interrupt(reason: EditInterrupt, owner?: string, requestId?: string): void | Promise<void> {
    const session = active;
    if (!session || (owner !== undefined && owner === session.owner)) {
      return;
    }

    const { transaction } = session;
    const modal = replayingRecordedMutation?.() && transaction.kind === 'edit' ? 'editPreview' : activeModal(session);
    const policy = interruptionPolicy(modal, reason, transaction.onInterrupt);
    if (policy === undefined) {
      return;
    }
    if (policy === 'block') {
      throw new Error(reason === 'brush-command'
        ? 'Lift the pen before changing the brush load.'
        : boundaryRefusal(modal, reason) ?? `Finish the active ${transaction.kind} before running ${reason}.`);
    }

    if (policy === 'commit') {
      return finish(session);
    }

    try {
      session.rollback(reason);
      transaction.complete('rolled-back', [], reason, requestId);
    } catch (error) {
      throw rolledBack(error);
    }

    async function finish(interaction: Interaction) {
      try {
        await interaction.commit?.(reason);
        transaction.complete('committed', [], reason);
      } catch (error) {
        throw rolledBack(error);
      }
    }

    function rolledBack(error: unknown) {
      transaction.complete('rolled-back', [], errorMessage(error), requestId);
      return error;
    }
  }

  function publish(opId: number, receipt: EditReceipt | null) {
    ready.set(opId, receipt);
    while (ready.has(nextReceipt)) {
      const next = ready.get(nextReceipt);
      ready.delete(nextReceipt++);
      if (next) {
        post(next);
      }
    }
  }
}

/** Selection commands run to completion on the queue. Only strokes and module previews outlive a command. */
function activeModal(interaction: Interaction) {
  return interaction.modal ?? (interaction.transaction.kind === 'stroke' ? 'stroke' : 'editPreview');
}

