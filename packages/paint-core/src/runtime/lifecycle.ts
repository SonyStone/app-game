import type { EditMilestone, EditReceipt } from '../protocol';

type Identity = Pick<EditMilestone, 'generation' | 'opId' | 'kind' | 'revision'> &
  ({ requestId: string; ingressSeq?: never } | { ingressSeq: number; requestId?: never });
type Outcome = EditMilestone extends infer Event
  ? Event extends EditMilestone ? Omit<Event, keyof Identity> : never
  : never;
type PresentationReason = Extract<EditMilestone, { milestone: 'presentation-skipped' }>['reason'];
type SaveReason = Extract<EditMilestone, { milestone: 'durability-skipped' }>['reason'];

/** Tracks each operation through its document boundary and independent render and storage work. */
export function createEditLifecycle({ identity, enabled, post }: {
  identity: () => { generation: number; ingressSeq: number };
  enabled: () => boolean;
  post: (event: EditMilestone) => void;
}) {
  const presentation = new Set<Identity>();
  const inFlight = new Set<Identity>();
  const durability = new Set<Identity>();
  let rendererEpoch = 0;
  let lastSave = { saveVersion: 0, savedRevision: 0 };

  return { start, frame, noPresentation, setRendererEpoch, captureSave, close };

  /** Allocates milestone state only for connections that consume it. */
  function start(opId: number, kind: EditReceipt['kind'], requestId?: string) {
    if (!enabled()) {
      return;
    }

    const { generation, ingressSeq } = identity();
    let correlation: { requestId: string } | { ingressSeq: number } =
      requestId === undefined ? { ingressSeq } : { requestId };
    let accepted = false;
    let committed: Identity | undefined;

    return {
      accept(revision: number, preview: boolean, previewRequestId?: string) {
        if (!accepted) {
          accepted = true;
          if (previewRequestId !== undefined) {
            correlation = { requestId: previewRequestId };
          }
          publish({ generation, opId, kind, revision, ...correlation }, { milestone: 'accepted', preview });
        }
      },
      settle({ revision, status, reason }: EditReceipt) {
        const operation = { generation, opId, kind, revision, ...correlation };
        if (status === 'committed') {
          committed = operation;
          presentation.add(operation);
          durability.add(operation);
          publish(operation, { milestone: 'committed' });
        } else {
          publish(operation, { milestone: status, ...(reason === undefined ? {} : { reason }) });
        }
      },
      hashed(documentHash: string) {
        if (committed) {
          publish(committed, { milestone: 'hashed', documentHash });
        }
      }
    };
  }

  /** Captures an exact revision after its primary submission. Older missed revisions are superseded. */
  function frame(revision: number, epoch: number) {
    if (presentation.size === 0 || epoch !== rendererEpoch) {
      return;
    }

    const captured: Identity[] = [];
    for (const op of presentation) {
      if (op.revision > revision) {
        continue;
      }

      presentation.delete(op);
      if (op.revision === revision) {
        inFlight.add(op);
        captured.push(op);
      } else {
        skipPresentation(op, 'superseded', epoch);
      }
    }

    return (reason?: PresentationReason) => {
      for (const op of captured) {
        if (inFlight.delete(op)) {
          if (reason) {
            skipPresentation(op, reason, epoch);
          } else {
            publish(op, { milestone: 'presented', rendererEpoch: epoch });
          }
        }
      }
    };
  }

  /** Explains why pending operations could not reach the primary view. */
  function noPresentation(reason: PresentationReason, revision = Infinity) {
    for (const op of presentation) {
      if (op.revision <= revision) {
        presentation.delete(op);
        skipPresentation(op, reason, rendererEpoch);
      }
    }

    if (reason === 'device-lost' || reason === 'closed') {
      for (const op of inFlight) {
        inFlight.delete(op);
        skipPresentation(op, reason, rendererEpoch);
      }
    }
  }

  /** A fence from a retired renderer can no longer certify presentation. */
  function setRendererEpoch(epoch: number) {
    for (const op of inFlight) {
      inFlight.delete(op);
      skipPresentation(op, 'device-lost', rendererEpoch);
    }
    rendererEpoch = epoch;
  }

  /** Captures the operations included in a checkpoint before its asynchronous write begins. */
  function captureSave(savedRevision: number, saveVersion: number) {
    lastSave = { saveVersion, savedRevision };
    if (!durability.size) {
      return;
    }

    const captured = [...durability].filter((op) => op.revision <= savedRevision);
    return (reason?: SaveReason) => {
      for (const op of captured) {
        if (!durability.has(op)) {
          continue;
        }

        if (reason !== 'failed') {
          durability.delete(op);
        }
        publish(op, reason === undefined
          ? { milestone: 'durable', saveVersion, savedRevision }
          : { milestone: 'durability-skipped', reason, saveVersion, savedRevision });
      }
    };
  }

  function close() {
    noPresentation('closed');
    for (const op of durability) {
      durability.delete(op);
      publish(op, { milestone: 'durability-skipped', reason: 'closed', ...lastSave });
    }
  }

  function skipPresentation(op: Identity, reason: PresentationReason, rendererEpoch: number) {
    publish(op, { milestone: 'presentation-skipped', reason, rendererEpoch });
  }

  function publish(op: Identity, outcome: Outcome) {
    post({ ...op, ...outcome });
  }
}
