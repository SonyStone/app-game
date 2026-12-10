import type { Sample } from '@app-game/paint-core/brush';
import type { PaintInputEnvelope } from '@app-game/paint-core/protocol';

/** Worker-only additions to the v1 wire. The kernel sees ordinary envelopes. */
export type PaintWorkerInput = (PaintInputEnvelope & { sampleBuffer?: SharedArrayBuffer }) | SampleRange;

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

      slots[at] = sample.x;
      slots[at + 1] = sample.y;
      slots[at + 2] = sample.pressure;
      slots[at + 3] = sample.time;
      slots[at + 4] = pointer;
      slots[at + 5] = tiltX ?? NaN;
      slots[at + 6] = tiltY ?? NaN;
      slots[at + 7] = rotation ?? NaN;
      slots[at + 8] = tangentialPressure ?? NaN;
    }
    return true;
  }
}

/** Decodes a ring descriptor in its message turn and releases the slots before calling normal runtime admission. */
export function createPaintWorkerInput(receive: (value: unknown, ownedSamples?: boolean) => boolean) {
  let generation: number | undefined;
  let seq = 0;
  let ring: ReturnType<typeof readRing>;

  return (value: unknown) => {
    if (!record(value) || value.version !== 1 || !positiveInteger(value.generation) ||
      !positiveInteger(value.seq) || !record(value.payload)) {
      receive(value);
      return;
    }

    if (value.payload.type === 'sample-range') {
      if (value.channel !== 'stream' || !ring || value.generation !== generation || value.seq <= seq) {
        return;
      }

      const payload = ring(value.payload);
      if (payload && receive({ version: 1, generation, seq: value.seq, channel: 'stream', payload }, true)) {
        seq = value.seq;
      }
      return;
    }

    if (!receive(value)) {
      return;
    }

    if (value.payload.type === 'init') {
      generation = value.generation;
      ring = readRing(value.sampleBuffer);
    }
    seq = value.seq;
  };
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
      const sample: Sample = { x: slots[at]!, y: slots[at + 1]!, pressure: slots[at + 2]!, time: slots[at + 3]! };
      const pointerType = pointerTypes[slots[at + 4]!];
      const tiltX = slots[at + 5]!;
      const tiltY = slots[at + 6]!;
      const rotation = slots[at + 7]!;
      const tangentialPressure = slots[at + 8]!;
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
const slotWidth = 9;
const slotBytes = slotWidth * Float64Array.BYTES_PER_ELEMENT;
const pointerTypes: readonly (string | undefined)[] = [undefined, '', 'pen', 'mouse', 'touch'];
