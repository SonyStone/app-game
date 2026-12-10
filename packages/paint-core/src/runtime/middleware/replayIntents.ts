import type { PaintIntentTape } from '../../intentLog/tape';
import type { PaintRuntimeCommand } from '../../protocol';
import type { Command } from '../context';
import { applyFeatureCommand } from '../featureCommand';
import type { PaintRuntimeMiddleware, RuntimeInitialState, RuntimeInput } from '../middleware';
import type { MutationPolicy } from '../mutationPolicy';
import type { RuntimeState } from '../runtimeState';
import { publishCommit } from '../drawingState';
import type { StrokeExecutionPlan } from '../strokeExecutionPlan';
import type { StrokeHooks } from '../strokeService';

/** The isolated runtime's deterministic inputs and queue fences. */
export type IntentReplayHooks = {
  signal: AbortSignal;
  engineVersion: PaintIntentTape['header']['engine'];
  /** Earlier engine-2 recordings allowed feature writes during contact. */
  featureInterruptsStroke?: true;
  baseline: RuntimeInitialState;
  strokeInputs: (seq: number) => { seed?: number; lod?: number };
  verifyStroke: (seq: number, plan: StrokeExecutionPlan) => Promise<void>;
  allocateId: () => string;
  progress: (draw: boolean) => boolean;
  queuedView: (seq: number) => boolean;
  beforeDispatch: (seq: number) => Promise<void> | undefined;
  /** Reports a raw command failure even when no replay probe is listening for runtime events. */
  recordedMutationFailed: (seq: number, type: PaintRuntimeCommand['type'], cause: unknown) => void;
  afterDispatch: (seq: number) => void;
  idle: NonNullable<StrokeHooks['idle']>;
};

/** Applies tape decisions at the same boundaries where they were captured. */
export function createReplayMiddleware(replay: IntentReplayHooks) {
  let host: RuntimeState;
  let dispatchSeq = 0;
  const legacy = replay.engineVersion === 1;
  const stroke: StrokeHooks = {
    idle: replay.idle,
    contactInputs: legacy ? ({ seed, lod }) => ({ seed, lod }) : () => replay.strokeInputs(dispatchSeq),
    onPlan: legacy ? undefined : (plan) => replay.verifyStroke(dispatchSeq, plan),
    drawProgress: replay.progress
  };
  return {
    connect(runtime: RuntimeState) { host = runtime; },
    dispatch,
    stroke,
    allocateId: replay.allocateId,
    initialState: replay.baseline,
    queueView: replay.queuedView,
    interruptOnFeature: !legacy && !replay.featureInterruptsStroke ? false as const : undefined
  };

  async function dispatch(input: RuntimeInput, next: Parameters<NonNullable<PaintRuntimeMiddleware['dispatch']>>[1]) {
    const { seq, command, validated } = input;
    dispatchSeq = seq;
    const permit = replay.beforeDispatch(seq);
    if (permit) {
      await permit;
    }

    try {
      // Recorded reads keep their queue fence. The replay driver's own probes run normally.
      if (permit && command.type === 'debug-probe' && command.probe.kind !== 'settle' && command.probe.kind !== 'inject-fault') {
        return;
      }

      if (legacy && validated && command.type === 'feature') {
        await mutateFeatureV1(host, command);
      } else {
        await next(validated ? rawMutationPolicy : undefined);
      }
    } catch (cause) {
      if (validated) {
        replay.recordedMutationFailed(seq, command.type, cause);
      }
      throw cause;
    } finally {
      replay.afterDispatch(seq);
    }
  }
}

/** Raw mutations in older tapes use the original preview interruption rules. */
const rawMutationPolicy = {
  editModal: 'editPreview', directHistory: true, checkLayerAction: false, throwImportFailure: true
} satisfies MutationPolicy;

/** Version 1 feature writes checked equality before interrupting and did not allocate a receipt. */
async function mutateFeatureV1(runtime: RuntimeState, command: Command<'feature'>) {
  const { document, transactions } = runtime;
  const next = applyFeatureCommand(runtime, command);
  const { feature } = command;
  const current = document.features;
  if (Object.hasOwn(current, feature) && JSON.stringify(current[feature]) === JSON.stringify(next)) {
    return;
  }

  await transactions.interrupt('feature', undefined, undefined, rawMutationPolicy.editModal);
  document.setFeature(feature, next, true);
  publishCommit(runtime);
}
