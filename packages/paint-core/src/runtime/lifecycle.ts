import type { EditMilestone, EditReceipt } from '../protocol';
import type { AdmissionState } from './runtimeState';

type Identity = Pick<EditMilestone, 'generation' | 'opId' | 'kind' | 'revision'> &
  ({ requestId: string; ingressSeq?: never } | { ingressSeq: number; requestId?: never });
type Outcome = EditMilestone extends infer Event
  ? Event extends EditMilestone ? Omit<Event, keyof Identity> : never
  : never;
type PresentationReason = Extract<EditMilestone, { milestone: 'presentation-skipped' }>['reason'];
type SaveReason = Extract<EditMilestone, { milestone: 'durability-skipped' }>['reason'];

type FrameMilestones = { epoch: number; operations: Identity[] };
type SaveMilestones = { savedRevision: number; saveVersion: number; operations: Identity[] };

/** Tracks each operation through its document boundary and independent render and storage work. */
export function createEditLifecycle({ admission, enabled, detailed = () => enabled, post }: {
  admission: Readonly<Pick<AdmissionState, 'generation' | 'dispatchSeq'>>;
  enabled: boolean;
  /** Detailed milestones are only allocated when a diagnostic subscriber is active. */
  detailed?: () => boolean;
  post: (event: EditMilestone) => void;
}) {
  const presentation = new Set<Identity>();
  const inFlight = new Set<Identity>();
  const durability = new Set<Identity>();
  let rendererEpoch = 0;
  let lastSave = { saveVersion: 0, savedRevision: 0 };
  let leaseLost = false;

  return {
    start, captureFrame, completeFrame, noPresentation, setRendererEpoch, captureSave, completeSave, loseLease, close,
    get needsPresentation() { return presentation.size !== 0; }
  };

  /** Allocates milestone state only for connections that consume it. */
  function start(opId: number, kind: EditReceipt['kind'], requestId?: string) {
    const trackDetails = detailed();
    if (!enabled || (!trackDetails && (kind !== 'edit' || requestId === undefined))) {
      return;
    }

    const { generation, dispatchSeq: ingressSeq } = admission;
    let correlation: { requestId: string } | { ingressSeq: number } =
      requestId === undefined ? { ingressSeq } : { requestId };
    let accepted = false;
    let settled: Identity | undefined;

    return {
      accept(revision: number, preview: boolean, previewRequestId?: string) {
        if (!accepted && (trackDetails || preview)) {
          accepted = true;
          if (previewRequestId !== undefined) {
            correlation = { requestId: previewRequestId };
          }
          publish({ generation, opId, kind, revision, ...correlation }, { milestone: 'accepted', preview });
        }
      },
      settle({ revision, status, reason }: EditReceipt) {
        if (!trackDetails) {
          return;
        }

        const operation = { generation, opId, kind, revision, ...correlation };
        settled = operation;
        if (status === 'committed') {
          presentation.add(operation);
          publish(operation, { milestone: 'committed' });
          if (leaseLost) {
            publish(operation, { milestone: 'durability-skipped', reason: 'lease-lost', ...lastSave });
          } else {
            durability.add(operation);
          }
        } else {
          publish(operation, { milestone: status, ...(reason === undefined ? {} : { reason }) });
        }
      },
      hashed(documentHash: string) {
        if (settled) {
          publish(settled, { milestone: 'hashed', documentHash });
        }
      }
    };
  }

  /** Captures all committed operations represented by this primary submission. */
  function captureFrame(revision: number, epoch: number): FrameMilestones | undefined {
    if (presentation.size === 0 || epoch !== rendererEpoch) {
      return;
    }

    const captured: Identity[] = [];
    for (const op of presentation) {
      if (op.revision > revision) {
        continue;
      }

      presentation.delete(op);
      inFlight.add(op);
      captured.push(op);
    }

    return { epoch, operations: captured };
  }

  /** Settles only the operations attached to this renderer submission. */
  function completeFrame({ epoch, operations }: FrameMilestones, reason?: PresentationReason) {
    for (const op of operations) {
      if (inFlight.delete(op)) {
        if (reason) {
          skipPresentation(op, reason, epoch);
        } else {
          publish(op, { milestone: 'presented', rendererEpoch: epoch });
        }
      }
    }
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
  function captureSave(savedRevision: number, saveVersion: number): SaveMilestones | undefined {
    lastSave = { saveVersion, savedRevision };
    if (!durability.size) {
      return;
    }

    return { savedRevision, saveVersion, operations: [...durability].filter((op) => op.revision <= savedRevision) };
  }

  /** A write certifies its captured revision and version, even after a newer edit. */
  function completeSave(checkpoint: SaveMilestones | undefined, reason?: SaveReason) {
    if (!checkpoint) {
      return;
    }

    const { savedRevision, saveVersion, operations } = checkpoint;
    for (const op of operations) {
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
  }

  function close() {
    noPresentation('closed');
    skipDurability('closed');
  }

  /** A lost lease permanently ends durability tracking for this runtime. */
  function loseLease() {
    leaseLost = true;
    skipDurability('lease-lost');
  }

  function skipDurability(reason: 'closed' | 'lease-lost') {
    for (const op of durability) {
      durability.delete(op);
      publish(op, { milestone: 'durability-skipped', reason, ...lastSave });
    }
  }

  function skipPresentation(op: Identity, reason: PresentationReason, rendererEpoch: number) {
    publish(op, { milestone: 'presentation-skipped', reason, rendererEpoch });
  }

  function publish(op: Identity, outcome: Outcome) {
    post({ ...op, ...outcome });
  }
}
