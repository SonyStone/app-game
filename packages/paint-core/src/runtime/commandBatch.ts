import type { PaintRuntimeCommand } from '../protocol';
import type { RuntimeState } from './runtimeState';

/** Coalesces consecutive waiting input packets without dropping real samples or crossing a queued command. */
export function batchCommand(runtime: RuntimeState, command: PaintRuntimeCommand): PaintRuntimeCommand | undefined {
  const strokeState = runtime.stroke;
  const admissionState = runtime.admission;
  if ((command.type === 'begin' || command.type === 'samples') && command.samples.length) {
    strokeState.receivedInputTime = command.samples.at(-1)?.time;
  }

  if (command.type === 'samples' && admissionState.pendingSamples) {
    for (const sample of command.samples) {
      admissionState.pendingSamples.samples.push(sample);
    }

    if (command.predicted) {
      admissionState.pendingSamples.predicted = command.predicted;
    }

    return;
  }

  // Only the latest of consecutive waiting replacements matters.
  if (command.type === 'replace-stroke' && admissionState.pendingReplace) {
    admissionState.pendingReplace.samples = command.samples;
    return;
  }

  if (command.type === 'replace-stroke') {
    command = { ...command };
    admissionState.pendingReplace = command;
  } else {
    admissionState.pendingReplace = undefined;
  }

  // Later packets append to this batch, so it must not share the caller's array.
  if (command.type === 'samples') {
    command = { ...command, samples: [...command.samples] };
    admissionState.pendingSamples = command;
  } else {
    admissionState.pendingSamples = undefined;
  }

  return command;
}

/** Releases a batch only when its handler starts. Replay middleware can suspend dispatch before that point. */
export function claimCommand({ admission }: RuntimeState, command: PaintRuntimeCommand) {
  if (admission.pendingSamples === command) {
    admission.pendingSamples = undefined;
  }
  if (admission.pendingReplace === command) {
    admission.pendingReplace = undefined;
  }
}
