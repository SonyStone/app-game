import type { PaintDocument, PaintModules } from '../composition/contracts';
import type { PaintEvent, PaintRuntimeCommand } from '../protocol';
import { errorMessage, type GpuError } from '@app-game/solid-gpu/errors';
import type { createEditTransactions } from './transactions';

/** Shared document, transport and queue for one runtime. Services own their mutable state. */
export type RuntimeContext = {
  document: PaintDocument;
  modules: PaintModules;
  transactions: ReturnType<typeof createEditTransactions>;
  post: (event: PaintEvent) => void;
  lifetime: Readonly<{ active: boolean }>;
  clock: RuntimeClock;
  /** Overrides only stroke idle timing when an intent session is active. */
  strokeIdle?: Pick<RuntimeClock, 'setTimeout' | 'clearTimeout'> & { elapsed: (elapsed: number) => number };
  /** Allocates IDs for new document planes. Replay supplies the original allocations in order. */
  allocateId?: () => string;
  /** Registers service cleanup before observers and engine resources are released. */
  onCleanup: (cleanup: () => void) => void;
  enqueue: (action: () => void | Promise<void>) => void;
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
