import type { PaintDocument, PaintModules } from '../composition/contracts';
import type { PaintEvent, PaintRuntimeCommand } from '../protocol';
import { errorMessage, type GpuError } from '@app-game/solid-gpu/errors';
import type { createEditTransactions } from './transactions';
import type { ClockWork, InlineFrame, PhaseEffects, PhaseWork } from './phaseWork';

/** Host dependencies shared by the phase handlers of one kernel. */
export type RuntimeContext = {
  document: PaintDocument;
  modules: PaintModules;
  transactions: ReturnType<typeof createEditTransactions>;
  post: (event: PaintEvent) => void;
  lifetime: Readonly<{ active: boolean }>;
  clock: RuntimeClock;
  /** Allocates IDs for new document planes. */
  allocateId: () => string;
  enqueue: (work: PhaseWork) => void;
  /** Runs clocks that may fire during backpressure, without starting another document command. */
  runClock: (work: ClockWork) => void;
  /** Advances this tick through the effects at the current publication boundary. */
  emit: (effects: PhaseEffects) => void;
  /** Presents before the current command can continue or reply. */
  drawInline: (reason: InlineFrame) => Promise<void>;
  background: (action: () => Promise<unknown>) => Promise<void>;
  failure: ReturnType<typeof createFailureReporter>;
};

/** Monotonic milliseconds and delayed callbacks for the runtime's ordered work. */
export type RuntimeClock = {
  now: () => number;
  setTimeout: (callback: () => void, delayMs: number) => TimerHandle;
  clearTimeout: (handle: TimerHandle | undefined) => void;
};

type TimerHandle = number | ReturnType<typeof globalThis.setTimeout>;

/** Resolve host APIs when called so runtimes can use host timer overrides. */
export const systemClock: RuntimeClock = {
  now: () => performance.now(),
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (handle) => globalThis.clearTimeout(handle)
};

/** Selects commands even when several discriminants share the same protocol member. */
export type Command<Type extends PaintRuntimeCommand['type'], Message = PaintRuntimeCommand> =
  Message extends { type: infer Kind } ? Type extends Kind ? Message & { type: Type } : never : never;

/** Reports command and background failures through the same transport. */
export function createFailureReporter(post: RuntimeContext['post']) {
  return (error: unknown, recoverable = false, code = rendererErrorCode(error), background = false) =>
    post({
      type: 'error',
      message: errorMessage(error),
      recoverable,
      ...(code ? { code } : {}),
      ...(background ? { background } : {})
    });
}

/** Reads the GPU error carried in the cause of a renderer failure. */
function rendererErrorCode(error: unknown): GpuError['code'] | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === 'object' && cause !== null && 'kind' in cause && cause.kind === 'gpu' && 'code' in cause
    ? (cause.code as GpuError['code'])
    : undefined;
}
