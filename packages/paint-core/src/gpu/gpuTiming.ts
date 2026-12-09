import type { commandBatch } from '@app-game/abr-paint/gpu/commandBatch';
import type { GraphProfiler } from './renderGraph';

/** CPU elapsed time includes encoding and any awaits. GPU elapsed time is null until sampled or when unavailable. */
export type PassTiming = { pass: string; gpuMs: number | null; cpuMs: number };

/** Requests timing support only when the adapter advertises it. */
export function timingFeatures(adapter: Pick<GPUAdapter, 'features'>): GPUFeatureName[] {
  return adapter.features.has('timestamp-query') ? ['timestamp-query'] : [];
}

/** Profiles successive frames without waiting for GPU work in the render path. */
export function createGpuTimer(device: GPUDevice, passCapacity: number, publish: (sample: PassTiming[]) => void) {
  const supported = device.features.has('timestamp-query');
  const slots: TimingSlot[] = [];
  let nextSlot = 0;
  let closed = false;
  let sequence = 0;
  let lastSample = 0;
  let publishedInitial = false;

  return {
    /** Finishing returns CPU timings. An optional callback receives GPU timings for this exact frame. */
    begin(frame: ReturnType<typeof commandBatch>, onGpuSample?: (sample: PassTiming[]) => void):
      GraphProfiler & { finish: () => PassTiming[] } {
      const id = ++sequence;
      const timings: PassTiming[] = [];
      let slot: TimingSlot | undefined;
      return { start, finish };

      function start(pass: string) {
        if (!timings.length && supported && !closed) {
          slot = takeSlot();
        }

        const index = timings.length * 2;
        mark(index);
        const cpuStart = performance.now();
        return () => {
          const cpuMs = performance.now() - cpuStart;
          mark(index + 1);
          timings.push({ pass, gpuMs: null, cpuMs });
        };
      }

      function mark(index: number) {
        if (!slot) {
          return;
        }

        // A tiny clear keeps Metal from eliding the marker. Pass boundaries also bracket copies and separate submissions.
        frame
          .encoder()
          .beginRenderPass({
            colorAttachments: [{ view: slot.markerView, loadOp: 'clear', storeOp: 'store' }],
            timestampWrites: { querySet: slot.queries, beginningOfPassWriteIndex: index }
          })
          .end();
      }

      function finish() {
        if (!slot) {
          if (!supported) {
            post(id, timings);
          }

          return timings;
        }

        const used = slot;
        if (closed || !timings.length) {
          // A toggle can arrive during an awaited layer load. Already encoded markers must be submitted first.
          frame.afterSubmit(() => {
            used.state = 'idle';
            if (closed) {
              destroySlot(used);
            }
          });
          return timings;
        }

        // Publish CPU data while waiting for the first GPU sample. Subsequent events can report the latest resolved frame.
        if (!publishedInitial) {
          publishedInitial = true;
          publish(timings);
        }

        const count = timings.length * 2;
        const bytes = count * BigUint64Array.BYTES_PER_ELEMENT;
        const encoder = frame.encoder();
        encoder.resolveQuerySet(slot.queries, 0, count, slot.resolve, 0);
        encoder.copyBufferToBuffer(slot.resolve, 0, slot.read, 0, bytes);
        frame.afterSubmit(() => readTimings(used, id, timings, bytes, onGpuSample));
        return timings;
      }
    },

    /** Discards late samples and releases the ring, deferring resources referenced by an unsubmitted frame. */
    destroy() {
      closed = true;
      for (const slot of slots) {
        if (slot.state !== 'encoding') {
          destroySlot(slot);
        }
      }
    }
  };

  function takeSlot() {
    for (let offset = 0; offset < ringSize; offset++) {
      const index = (nextSlot + offset) % ringSize;
      const slot = slots[index] ?? (slots[index] = createSlot(device, passCapacity * 2));
      if (slot.state === 'idle') {
        slot.state = 'encoding';
        nextSlot = (index + 1) % ringSize;
        return slot;
      }
    }
  }

  function readTimings(
    slot: TimingSlot, id: number, timings: PassTiming[], bytes: number, onGpuSample?: (sample: PassTiming[]) => void
  ) {
    if (closed) {
      destroySlot(slot);
      return;
    }

    slot.state = 'reading';
    void slot.read
      .mapAsync(GPUMapMode.READ, 0, bytes)
      .then(() => {
        if (closed) {
          return;
        }

        const values = new BigUint64Array(slot.read.getMappedRange(0, bytes));
        const measured = timings.map((timing, index) => {
          const start = values[index * 2]!;
          const end = values[index * 2 + 1]!;
          return { ...timing, gpuMs: start > 0n && end >= start ? Number(end - start) / 1_000_000 : null };
        });
        slot.read.unmap();
        post(id, measured);
        onGpuSample?.(measured);
      })
      .catch(() => {
        // A rejected map can follow device loss. Leave the last resolved sample and its sequence intact.
        if (!closed && !lastSample) {
          publish(timings);
        }
      })
      .finally(() => {
        slot.state = 'idle';
      });
  }

  function post(id: number, sample: PassTiming[]) {
    if (!closed && id > lastSample && sample.length) {
      lastSample = id;
      publish(sample);
    }
  }
}

const ringSize = 3;

type TimingSlot = {
  queries: GPUQuerySet;
  resolve: GPUBuffer;
  read: GPUBuffer;
  marker: GPUTexture;
  markerView: GPUTextureView;
  state: 'idle' | 'encoding' | 'reading';
};

function createSlot(device: GPUDevice, count: number): TimingSlot {
  const size = count * BigUint64Array.BYTES_PER_ELEMENT;
  const marker = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
  return {
    queries: device.createQuerySet({ type: 'timestamp', count }),
    resolve: device.createBuffer({ size, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
    read: device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
    marker,
    markerView: marker.createView(),
    state: 'idle'
  };
}

function destroySlot(slot: TimingSlot) {
  slot.queries.destroy();
  slot.resolve.destroy();
  slot.read.destroy();
  slot.marker.destroy();
}
