import type { Sample } from '@app-game/paint-core/brush';
import type { createPaintRuntime } from '@app-game/paint-core/paintRuntime';
import type { PaintInputEnvelope, PaintOutputEnvelope } from '@app-game/paint-core/protocol';

/** Worker-only additions to the v1 wire. The kernel sees ordinary envelopes. */
export type PaintWorkerInput = (PaintInputEnvelope & { sampleBuffer?: SharedArrayBuffer }) | SampleRange;

/** Only the worker adds this acknowledgement to the ready envelope once it has mapped the offered buffer. */
export type PaintWorkerOutput = PaintOutputEnvelope & { sampleBufferAdopted?: true };

type Samples = Extract<PaintInputEnvelope['payload'], { type: 'samples' }>;
type EnvelopeHeader = Pick<PaintInputEnvelope, 'version' | 'generation' | 'seq'>;
type SampleRange = EnvelopeHeader & {
  channel: 'stream';
  payload: { type: 'sample-range'; start: number; count: number; predictedCount?: number };
};

/** Allocates one bounded single-producer, single-consumer ring for an isolated worker connection. */
export function createSharedPaintSamples(capacity = maxCapacity) {
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    return;
  }

  if (capacity < 1 || capacity > maxCapacity || (capacity & (capacity - 1)) !== 0 || !Number.isInteger(capacity)) {
    throw new RangeError('Paint sample ring capacity must be a power of two.');
  }

  const sampleBuffer = new SharedArrayBuffer(headerBytes + capacity * slotBytes);
  const { counters, slots } = ringViews(sampleBuffer);
  let written = 0;

  return { sampleBuffer, write };

  /** Publishes a whole packet or leaves the write cursor untouched for postMessage fallback. */
  function write({ version, generation, seq }: EnvelopeHeader, { samples, predicted }: Samples): SampleRange | undefined {
    const count = samples.length;
    const predictedCount = predicted?.length;
    const total = count + (predictedCount ?? 0);
    const inFlight = (written - Atomics.load(counters, releasedIndex)) >>> 0;
    if (total === 0 || total > capacity - inFlight || !writeSamples(samples, written) ||
      (predicted && !writeSamples(predicted, written + count))) {
      return;
    }

    const start = written;
    written = (written + total) >>> 0;
    Atomics.store(counters, publishedIndex, written);
    return { version, generation, seq, channel: 'stream', payload: { type: 'sample-range', start, count, predictedCount } };
  }

  function writeSamples(samples: Sample[], start: number) {
    for (let index = 0; index < samples.length; index++) {
      const at = ((start + index) & (capacity - 1)) * slotWidth;
      const sample = samples[index];
      if (!sample || typeof sample.x !== 'number' || typeof sample.y !== 'number' ||
        typeof sample.pressure !== 'number' || typeof sample.time !== 'number') {
        return false;
      }

      const { pointerType, tiltX, tiltY, rotation, tangentialPressure } = sample;
      const pointer = pointerTypes.indexOf(pointerType);
      // Future device strings and malformed samples take the regular wire path without losing information.
      if (pointer < 0 || !optionalAxis(tiltX) || !optionalAxis(tiltY) ||
        !optionalAxis(rotation) || !optionalAxis(tangentialPressure)) {
        return false;
      }

      slots[at + sampleSlots.x] = sample.x;
      slots[at + sampleSlots.y] = sample.y;
      slots[at + sampleSlots.pressure] = sample.pressure;
      slots[at + sampleSlots.time] = sample.time;
      slots[at + sampleSlots.pointerType] = pointer;
      slots[at + sampleSlots.tiltX] = tiltX ?? NaN;
      slots[at + sampleSlots.tiltY] = tiltY ?? NaN;
      slots[at + sampleSlots.rotation] = rotation ?? NaN;
      slots[at + sampleSlots.tangentialPressure] = tangentialPressure ?? NaN;
    }
    return true;
  }
}

/** Maps the ring after init admission and decodes ranges in their message turn, after checking their wire headers. */
export function createPaintWorkerInput(runtime: Pick<ReturnType<typeof createPaintRuntime>, 'receive' | 'receiveTransportSamples'>) {
  let ring: ReturnType<typeof readRing>;

  return {
    get sampleBufferAdopted() {
      return ring !== undefined;
    },
    receive
  };

  function receive(value: unknown) {
    if (!record(value) || !record(value.payload)) {
      runtime.receive(value);
      return;
    }

    const { generation, payload, seq } = value;
    if (payload.type === 'sample-range') {
      if (value.version !== 1 || !positiveInteger(generation) || !positiveInteger(seq)) {
        throw new Error('Invalid Paint sample range envelope.');
      }

      runtime.receiveTransportSamples({ generation, seq }, () => (
        value.channel === 'stream' ? ring?.(payload) : undefined
      ));
      return;
    }

    if (runtime.receive(value) && payload.type === 'init') {
      ring = readRing(value.sampleBuffer);
    }
  }
}

function readRing(buffer: unknown) {
  if (typeof SharedArrayBuffer === 'undefined' || !(buffer instanceof SharedArrayBuffer)) {
    return;
  }

  const capacity = (buffer.byteLength - headerBytes) / slotBytes;
  if (!positiveInteger(capacity) || capacity > maxCapacity || (capacity & (capacity - 1)) !== 0) {
    return;
  }

  const { counters, slots } = ringViews(buffer);
  let released = 0;

  return ({ start, count, predictedCount }: Record<string, unknown>): Samples | undefined => {
    if (start !== released || !nonnegativeInteger(count) ||
      (predictedCount !== undefined && !nonnegativeInteger(predictedCount))) {
      return;
    }

    const total = count + (predictedCount ?? 0);
    const published = (Atomics.load(counters, publishedIndex) - released) >>> 0;
    if (total === 0 || total > capacity || total > published) {
      return;
    }

    const samples = readSamples(released, count);
    const predicted = predictedCount === undefined ? undefined : readSamples(released + count, predictedCount);
    released = (released + total) >>> 0;
    Atomics.store(counters, releasedIndex, released);
    return predicted === undefined ? { type: 'samples', samples } : { type: 'samples', samples, predicted };
  };

  function readSamples(start: number, count: number) {
    const samples = new Array<Sample>(count);
    for (let index = 0; index < count; index++) {
      const at = ((start + index) & (capacity - 1)) * slotWidth;
      const sample: Sample = {
        x: slots[at + sampleSlots.x]!, y: slots[at + sampleSlots.y]!,
        pressure: slots[at + sampleSlots.pressure]!, time: slots[at + sampleSlots.time]!
      };
      const pointerType = pointerTypes[slots[at + sampleSlots.pointerType]!];
      const tiltX = slots[at + sampleSlots.tiltX]!;
      const tiltY = slots[at + sampleSlots.tiltY]!;
      const rotation = slots[at + sampleSlots.rotation]!;
      const tangentialPressure = slots[at + sampleSlots.tangentialPressure]!;
      if (pointerType !== undefined) {
        sample.pointerType = pointerType;
      }
      if (!Number.isNaN(tiltX)) {
        sample.tiltX = tiltX;
      }
      if (!Number.isNaN(tiltY)) {
        sample.tiltY = tiltY;
      }
      if (!Number.isNaN(rotation)) {
        sample.rotation = rotation;
      }
      if (!Number.isNaN(tangentialPressure)) {
        sample.tangentialPressure = tangentialPressure;
      }
      samples[index] = sample;
    }
    return samples;
  }
}

function ringViews(buffer: SharedArrayBuffer) {
  return { counters: new Int32Array(buffer, 0, 2), slots: new Float64Array(buffer, headerBytes) };
}

function optionalAxis(value: unknown) {
  return value === undefined || (typeof value === 'number' && !Number.isNaN(value));
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function positiveInteger(value: unknown): value is number {
  return nonnegativeInteger(value) && value > 0;
}

// The two cursors count slots modulo 2^32. A power-of-two capacity divides that modulus.
const publishedIndex = 0;
const releasedIndex = 1;
const headerBytes = 2 * Int32Array.BYTES_PER_ELEMENT;
const maxCapacity = 1024;
const sampleSlots = {
  x: 0, y: 1, pressure: 2, time: 3, pointerType: 4, tiltX: 5, tiltY: 6, rotation: 7, tangentialPressure: 8
} satisfies Record<keyof Sample, number>;
const slotWidth = Object.keys(sampleSlots).length;
const slotBytes = slotWidth * Float64Array.BYTES_PER_ELEMENT;
const pointerTypes: readonly (string | undefined)[] = [undefined, '', 'pen', 'mouse', 'touch'];
