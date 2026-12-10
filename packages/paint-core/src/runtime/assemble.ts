import { replayPaintIntents, type IntentReplayHooks } from '../intentLog/replay';
import { paintDebugEnabled } from '../paintDebugEnabled';
import type { RecordedMutation } from '../protocol/validate';
import { systemClock } from './context';
import { createDiagnosticMiddleware } from './middleware/diagnostics';
import { createPaintKernel, type PaintRuntimeOptions as KernelOptions } from './paintKernel';

/** Optional host dependencies for an ordered drawing runtime. */
export type PaintRuntimeOptions = KernelOptions & {
  /** Used by an isolated runtime driven by a tape. */
  intentReplay?: IntentReplayHooks;
};

/** Assembles the kernel and the diagnostic extensions available in this build. */
export function createPaintRuntime(
  output: Parameters<typeof createPaintKernel>[0],
  close: Parameters<typeof createPaintKernel>[1],
  modules: Parameters<typeof createPaintKernel>[2],
  { intentReplay, ...options }: PaintRuntimeOptions = {}
) {
  const middleware = paintDebugEnabled ? createDiagnosticMiddleware({
    clock: options.clock ?? systemClock,
    wire: typeof output !== 'function',
    replay: intentReplay,
    runReplay: replayPaintIntents
  }) : undefined;
  const { receiveValidated, ...runtime } = createPaintKernel(output, close, modules, options, middleware);
  return {
    ...runtime,
    /** Admits a raw mutation already validated by the tape decoder. */
    receiveRecordedMutation(command: RecordedMutation, generation: number, seq: number) {
      if (!intentReplay) {
        throw new Error('Recorded Paint mutations require a replay runtime.');
      }
      receiveValidated(command, generation, seq);
    }
  };
}
