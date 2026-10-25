/** GPU milliseconds per pass label of one measured run. */
export type PassTimes = ReadonlyMap<string, number>;

/**
 * Measures how long labeled compute passes take on the GPU with timestamp queries. Returns
 * `undefined` when the device lacks `timestamp-query`. A run is every pass recorded between two
 * `collect` calls; passes sharing a label add up. Readback is asynchronous and skips runs while the
 * previous result is still mapping, so `latest` lags a frame or two behind.
 */
export function createGpuTimer(device: GPUDevice) {
  if (!device.features.has('timestamp-query')) {
    return undefined;
  }

  const querySet = device.createQuerySet({ type: 'timestamp', count: MAX_PASSES * 2 });
  const resolved = device.createBuffer({
    size: MAX_PASSES * 16,
    usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC
  });
  const readback = device.createBuffer({
    size: MAX_PASSES * 16,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
  });
  let labels: string[] = [];
  let reading = false;
  let latest: PassTimes = new Map();

  return {
    /** Timestamp writes for the run's next pass; `undefined` while the last run still reads back or the run is full. */
    pass(label: string): GPUComputePassTimestampWrites | undefined {
      if (reading || labels.length >= MAX_PASSES) {
        return undefined;
      }

      labels.push(label);
      return {
        querySet,
        beginningOfPassWriteIndex: labels.length * 2 - 2,
        endOfPassWriteIndex: labels.length * 2 - 1
      };
    },

    /** Copies the run's timestamps out; call after its last pass, before the encoder is submitted. */
    collect(encoder: GPUCommandEncoder) {
      if (reading || labels.length === 0) {
        return;
      }

      const run = labels;
      const bytes = run.length * 16;
      labels = [];
      encoder.resolveQuerySet(querySet, 0, run.length * 2, resolved, 0);
      encoder.copyBufferToBuffer(resolved, 0, readback, 0, bytes);
      reading = true;
      queueMicrotask(() =>
        readback
          .mapAsync(GPUMapMode.READ, 0, bytes)
          .then(() => {
            const stamps = new BigUint64Array(readback.getMappedRange(0, bytes));
            const totals = new Map<string, number>();
            run.forEach((label, i) => {
              const elapsed = stamps[i * 2 + 1] > stamps[i * 2] ? Number(stamps[i * 2 + 1] - stamps[i * 2]) / 1e6 : 0;
              totals.set(label, (totals.get(label) ?? 0) + elapsed);
            });
            readback.unmap();
            latest = totals;
          })
          .catch(() => undefined)
          .finally(() => {
            reading = false;
          })
      );
    },

    /** GPU milliseconds per label in the last measured run. */
    latest() {
      return latest;
    }
  };
}

/** Most passes one run can time. */
const MAX_PASSES = 16;
