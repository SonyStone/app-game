import type { PaintRuntimeCommand } from '../protocol';
import type { RuntimeState } from './runtimeState';

/** Coalesces consecutive waiting input packets without dropping real samples or crossing a queued command. */
export function batchCommand({ batch }: RuntimeState, command: PaintRuntimeCommand, ownedSamples: boolean): PaintRuntimeCommand | undefined {
  if ((command.type === 'begin' || command.type === 'samples') && command.samples.length) {
    batch.receivedInputTime = command.samples.at(-1)?.time;
  }

  if (command.type === 'samples' && batch.pendingSamples) {
    for (const sample of command.samples) {
      batch.pendingSamples.samples.push(sample);
    }

    if (command.predicted !== undefined) {
      batch.pendingSamples.predicted = command.predicted;
    }

    return;
  }

  // Only the latest of consecutive waiting replacements matters.
  if (command.type === 'replace-stroke' && batch.pendingReplace) {
    batch.pendingReplace.samples = command.samples;
    return;
  }

  if (command.type === 'replace-stroke') {
    command = { ...command };
    batch.pendingReplace = command;
  } else {
    batch.pendingReplace = undefined;
  }

  // Later packets append to this batch. Only transfer-owned arrays can be grown in place.
  if (command.type === 'samples') {
    if (!ownedSamples) {
      command = { ...command, samples: [...command.samples] };
    }
    batch.pendingSamples = command;
  } else {
    batch.pendingSamples = undefined;
  }

  return command;
}

/** Releases a batch only when its handler starts. Replay middleware can suspend dispatch before that point. */
export function claimCommand({ batch }: RuntimeState, command: PaintRuntimeCommand) {
  if (batch.pendingSamples === command) {
    batch.pendingSamples = undefined;
  }
  if (batch.pendingReplace === command) {
    batch.pendingReplace = undefined;
  }
}
