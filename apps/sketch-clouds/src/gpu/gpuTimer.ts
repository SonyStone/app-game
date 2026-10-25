/**
 * Measures how long a run of compute passes takes on the GPU with timestamp queries. Returns
 * `undefined` when the device lacks `timestamp-query`. Readback is asynchronous and skips frames
 * while the previous result is still mapping, so `latest` lags a frame or two behind.
 */
export function createGpuTimer(device: GPUDevice) {
  if (!device.features.has('timestamp-query')) {
    return undefined;
  }

  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
  const resolved = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const readback = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  let reading = false;
  let latest: number | undefined;

  return {
    /** Timestamp writes for one pass of the run: the first records the start, the last the end. */
    writes(first: boolean, last: boolean): GPUComputePassTimestampWrites | undefined {
      if (reading || (!first && !last)) {
        return undefined;
      }

      return {
        querySet,
        ...(first ? { beginningOfPassWriteIndex: 0 } : {}),
        ...(last ? { endOfPassWriteIndex: 1 } : {})
      };
    },

    /** Copies the run's timestamps out after its last pass; `passes` divides the time per sample. */
    collect(encoder: GPUCommandEncoder, passes: number) {
      if (reading || passes === 0) {
        return;
      }

      encoder.resolveQuerySet(querySet, 0, 2, resolved, 0);
      encoder.copyBufferToBuffer(resolved, 0, readback, 0, 16);
      reading = true;
      queueMicrotask(() =>
        readback
          .mapAsync(GPUMapMode.READ)
          .then(() => {
            const [start, end] = new BigUint64Array(readback.getMappedRange());
            readback.unmap();
            if (end > start) {
              latest = Number(end - start) / 1e6 / passes;
            }
          })
          .catch(() => undefined)
          .finally(() => {
            reading = false;
          })
      );
    },

    /** GPU milliseconds per sample of the last measured run. */
    latest() {
      return latest;
    }
  };
}
