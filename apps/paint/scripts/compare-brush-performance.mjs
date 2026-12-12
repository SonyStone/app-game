/**
 * Compare a benchmark result with a baseline recorded on the same configuration.
 *
 * The configuration includes the cache and scheduling modes, the device label, the WebGPU adapter (`adapter.info` vendor, architecture, device,
 * description), the viewport, and `devicePixelRatio`. The browser user agent is recorded but not compared, so a
 * Chrome update does not invalidate a baseline; a different GPU or display configuration does. Adapter fields the
 * baseline does not record (older baselines lack `gpu.device`) cannot be verified and produce warnings instead of
 * failures. Tolerances absorb timing noise, not missing cases or lost ink.
 *
 * @returns `failures` block acceptance; `warnings` describe what could not be verified.
 */
export function compareBrushPerformance(baseline, actual) {
  const warnings = [];
  if (baseline.schema !== 1 || actual.schema !== 1) {
    return { failures: ['Unsupported benchmark schema. Record a new baseline with the current runner.'], warnings };
  }

  const configuration = compareConfiguration(baseline.environment ?? {}, actual.environment ?? {}, warnings);
  if (configuration.length) {
    return {
      failures: [
        ...configuration,
        'Use matching device, GPU, viewport, cache and scheduling settings.'
      ],
      warnings
    };
  }

  if (JSON.stringify(baseline.cases.map(c => c.id)) !== JSON.stringify(actual.cases.map(c => c.id))) {
    return {
      failures: ['Benchmark cases changed or are missing. Review the workload before creating a new baseline.'],
      warnings
    };
  }

  const legacy = baseline.environment?.cacheMode === undefined;
  const failures = [];
  const skipped = new Set();
  for (const [index, previous] of baseline.cases.entries()) {
    const current = actual.cases[index];
    for (const field of ['preset', 'size', 'distance', 'lod', 'mixing']) {
      if (current[field] !== previous[field]) {
        failures.push(`${current.id}: workload ${field} changed.`);
      }
    }

    for (const [field, factor, slack] of tolerances) {
      if (legacy && previous[field] === undefined && smoothnessMetrics.has(field)) {
        skipped.add(field);
        continue;
      }

      if (previous[field] < 0 || !Number.isFinite(current[field]) || !Number.isFinite(previous[field]) || current[field] < 0 ||
          current[field] > previous[field] * factor + slack) {
        failures.push(`${current.id}: ${field} regressed (${previous[field]} → ${current[field]}).`);
      }
    }

    if (!Number.isSafeInteger(current.stamps) || current.stamps <= 0 || current.stamps !== previous.stamps) {
      failures.push(`${current.id}: stamps changed (${previous.stamps} → ${current.stamps}).`);
    }

    if (!Number.isInteger(current.pixelHash) || current.pixelHash !== previous.pixelHash) {
      failures.push(`${current.id}: output hash missing or changed. Visual review required.`);
    }
  }

  if (skipped.size) {
    warnings.push(`Legacy baseline lacks ${[...skipped].join(', ')} for some cases. Those comparisons were skipped.`);
  }

  return { failures, warnings };
}

/** Returns one failure per differing configuration field; appends unverifiable adapter fields to `warnings`. */
function compareConfiguration(baseline, actual, warnings) {
  const failures = [];
  // Results recorded before the runtime option always drained the queue after each frame.
  if ((baseline.progressMode ?? 'serial') !== (actual.progressMode ?? 'serial')) {
    failures.push('Configuration progressMode differs. Use the same frame scheduling mode for both runs.');
  }

  // The original runner always forced a 16-tile cache.
  if (baseline.cacheMode === undefined && baseline.cacheTiles === undefined) {
    baseline = { ...baseline, cacheMode: 'stress', cacheTiles: 16 };
  }

  for (const field of ['cacheMode', 'cacheTiles', 'device', 'width', 'height', 'dpr']) {
    if (baseline[field] !== actual[field]) {
      failures.push(`Configuration ${field} differs (${baseline[field]} → ${actual[field]}).`);
    }
  }

  for (const field of adapterFields) {
    const expected = baseline.gpu?.[field];
    const current = actual.gpu?.[field];
    if (expected === undefined) {
      warnings.push(`Baseline does not record GPU adapter ${field}; ${JSON.stringify(current)} cannot be verified.`);
    } else if (expected !== current) {
      failures.push(`GPU adapter ${field} differs (${JSON.stringify(expected)} → ${JSON.stringify(current)}).`);
    }
  }
  return failures;
}

/** `GPUAdapterInfo` fields that identify the GPU configuration. */
const adapterFields = ['vendor', 'architecture', 'device', 'description'];

const smoothnessMetrics = new Set(['p95FrameGapMs', 'frameWaitMs', 'capacityWaitMs']);

/** Metric, allowed ratio over the baseline, and absolute slack in the metric's unit. */
const tolerances = [
  ['drawMs', 1.25, 10], ['finishMs', 1.35, 10], ['maxFrameGapMs', 1.35, 16],
  ['p95FrameGapMs', 1.35, 16], ['frameWaitMs', 1.5, 32], ['capacityWaitMs', 1.5, 16],
  ['submissions', 1.15, 8], ['gpuBytes', 1.15, 1048576]
];
