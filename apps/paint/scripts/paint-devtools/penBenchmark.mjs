import { z } from 'zod';
import { captureScreenshot } from './artifacts.mjs';
import { loadPen, penSource, summarizeStroke } from './penLibrary.mjs';

/** Source and placement are the same for a one-off replay and a timed series. */
export const replaySchema = z.strictObject({
  source: penSource,
  placement: z.enum(['center', 'original']).default('center')
    .describe('Center the stroke on the live canvas without scaling or retain the recorded viewport CSS coordinates.')
});

/** Optional budgets apply to every measured run. The warmup is excluded. */
export const benchmarkSchema = replaySchema.extend({
  runs: z.number().int().min(1).max(10).default(3),
  warmup: z.boolean().default(true).describe('Replay once before the measured runs.'),
  maxInputP95Ms: z.number().positive().optional().describe('Upper bound for processed input age p95 in each run.'),
  maxFrameP95Ms: z.number().positive().optional().describe('Upper bound for frame CPU plus GPU wait p95 in each run.'),
  outputDir: z.string().min(1).optional().describe('Save the first measured composition here, default test-results/devtools.')
});

/** Replays a single contact against the active brush. Leaves its edit in the live drawing. */
export async function replayPen({ source, placement }, invoke) {
  const events = await readContact(source);
  const { brush, tool, camera } = await invoke('waitSettled');
  const result = await invoke('replayPenStroke', [events, placement], 120_000);
  await invoke('waitSettled');
  return { input: summarizeStroke(events), placement, brush, tool, camera, ...result, documentHash: await invoke('getDocumentHash') };
}

/** Benchmarks identical input on a disposable tab. Each stroke replaces redo history. Verify the pixel baseline after each undo. */
export async function benchmarkBrush(args, invoke) {
  const events = await readContact(args.source);
  const input = summarizeStroke(events);
  const { brush, tool, camera } = await invoke('waitSettled');
  const baselineHash = await invoke('getDocumentHash');
  const runs = [];
  const failures = [];
  let capture;

  for (let i = args.warmup ? 0 : 1; i <= args.runs; i++) {
    const result = await invoke('replayPenStroke', [events, args.placement], 120_000);
    const { timing, errors, warnings } = result;
    try {
      const diagnostic = errors[0] ?? warnings.find(warning => warning.source === 'engine');
      if (diagnostic) {
        failures.push(`${i ? 'Run ' + i : 'Warmup'}: ${diagnostic.message}`);
      }

      if (i === 0) {
        continue;
      }

      const documentHash = await invoke('getDocumentHash');
      if (documentHash === baselineHash) {
        failures.push(`Run ${i}: no document change.`);
      }
      if (!timing.processedInputAgeMs || !timing.totalMs) {
        failures.push(`Run ${i}: no completed input frames. Check diagnostics and try a longer stroke.`);
      } else {
        if (args.maxInputP95Ms !== undefined && timing.processedInputAgeMs.p95 > args.maxInputP95Ms) {
          failures.push(`Run ${i}: input p95 ${timing.processedInputAgeMs.p95} ms exceeds ${args.maxInputP95Ms} ms.`);
        }
        if (args.maxFrameP95Ms !== undefined && timing.totalMs.p95 > args.maxFrameP95Ms) {
          failures.push(`Run ${i}: frame p95 ${timing.totalMs.p95} ms exceeds ${args.maxFrameP95Ms} ms.`);
        }
      }

      if (i === 1) {
        capture = await captureScreenshot({ target: 'composed', outputDir: args.outputDir }, invoke);
      }
      runs.push({ documentHash, ...result });
    } finally {
      await undoStroke(result.receipt, baselineHash, invoke);
    }
  }

  return {
    input, placement: args.placement, brush, tool, camera, baselineHash, capture,
    passed: failures.length === 0, failures, identicalHashes: runs.every(run => run.documentHash === runs[0].documentHash), runs
  };
}

async function readContact(source) {
  const { events } = await loadPen(source);
  if (events.some(e => e.time < 0 || e.time > 30_000 || e.coalesced?.some(p => p.time < 0 || p.time > 30_000))) {
    throw new Error('A pen replay must fit in 30 seconds. Increase speed with paint_pen_generate.');
  }
  return events;
}

async function undoStroke(receipt, baselineHash, invoke) {
  const last = await invoke('getLastReceipt');
  if (last?.kind !== 'stroke' || last.status !== 'committed' || last.opId !== receipt.opId || last.revision !== receipt.revision) {
    throw new Error('The editor changed during the benchmark. Stopping without undoing another edit.');
  }

  const outcome = await invoke('dispatch', ['history.undo']);
  if (outcome.status !== 'committed') {
    throw new Error('Failed to undo the benchmark stroke: ' + (outcome.reason ?? outcome.status));
  }
  await invoke('waitSettled');
  if (await invoke('getDocumentHash') !== baselineHash) {
    throw new Error('The document hash after undo differs from the benchmark baseline. Stopping.');
  }
}
