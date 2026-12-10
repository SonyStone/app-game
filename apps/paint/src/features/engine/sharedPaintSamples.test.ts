// @vitest-environment node
import type { Sample } from '@app-game/paint-core/brush';
import { encodePaintInput } from '@app-game/paint-core/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPaintWorkerInput, createSharedPaintSamples } from './sharedPaintSamples';

beforeEach(() => vi.stubGlobal('crossOriginIsolated', true));
afterEach(() => vi.unstubAllGlobals());

it('wraps across the end of the ring without changing sample values or prediction presence', () => {
  const { wire, ring, receive, accept } = connection();
  const original = packet([sample(1), sample(2), sample(3)]);
  const first = wire(original);
  receive(ring.write(first, original));

  const cleared = packet([{ ...sample(4), tiltX: -0, tiltY: 31, rotation: 0.125, tangentialPressure: -0.3 }, sample(5)], []);
  const wrapped = ring.write(wire(cleared), cleared)!;
  expect(wrapped.payload.start).toBe(3);
  receive(wrapped);

  const predicted = packet([], [sample(6)]);
  const last = wire(predicted);
  receive(ring.write(last, predicted));
  expect(accept.mock.calls).toEqual([[first, true], [{ ...wrapped, payload: cleared }, true], [last, true]]);
});

it('interleaves full packets and controls in sequence even while all ring slots are occupied', () => {
  const { wire, ring, receive, accept } = connection();
  const first = packet([sample(1), sample(2), sample(3), sample(4)]);
  const range = ring.write(wire(first), first)!;
  const fallback = packet([sample(5)], [sample(6)]);
  const full = wire(fallback);
  expect(ring.write(full, fallback)).toBeUndefined();
  const view = wire({ type: 'telemetry', enabled: true });

  receive(range);
  receive(full);
  receive(view);
  const clear = packet([sample(7)], []);
  receive(ring.write(wire(clear), clear));
  expect(accept.mock.calls).toEqual([
    [{ ...range, payload: first }, true], [full], [view],
    [{ ...full, seq: 5, payload: clear }, true]
  ]);
});

it('rejects bad cursors and counts without releasing the current packet', () => {
  const { wire, ring, receive, accept } = connection(1);
  const one = packet([sample(1)]);
  const first = ring.write(wire(one), one)!;
  expect(() => receive({ ...first, payload: { ...first.payload, start: 1 } })).toThrow('Unreadable sample range');
  expect(() => receive({ ...first, payload: { ...first.payload, count: 2 } })).toThrow('Unreadable sample range');
  expect(ring.write(wire(one), one)).toBeUndefined();
  expect(accept).not.toHaveBeenCalled();

  receive(first);
  expect(accept).toHaveBeenCalledExactlyOnceWith({ ...first, payload: one }, true);
});

it('declines an unsupported ring and reports its ranges as unreadable', () => {
  const { wire, ring, receive, accept, input } = connection(1, new SharedArrayBuffer(8));
  expect(input.sampleBufferAdopted).toBe(false);

  const one = packet([sample(1)]);
  expect(() => receive(ring.write(wire(one), one))).toThrow('Unreadable sample range');
  expect(accept).not.toHaveBeenCalled();
});

it('falls back for unknown pointer strings or invalid axes without publishing a partial packet', () => {
  const { wire, ring, receive, accept } = connection(2);
  for (const other of [{ ...sample(2), pointerType: 'future-pen' }, { ...sample(2), tiltX: NaN }]) {
    const input = packet([sample(1), other]);
    const message = wire(input);
    expect(ring.write(message, input)).toBeUndefined();
    receive(message);
    expect(accept).toHaveBeenLastCalledWith(message);
  }
  const input = packet([sample(1), sample(2)]);
  receive(ring.write(wire(input), input));
  expect(accept).toHaveBeenLastCalledWith(expect.objectContaining({ payload: input }), true);
});

function connection(capacity = 4, sampleBuffer?: SharedArrayBuffer) {
  const ring = createSharedPaintSamples(capacity)!;
  const accept = vi.fn<(value: unknown, ownedSamples?: boolean) => boolean>(() => true);
  const input = createPaintWorkerInput({
    receive: accept,
    receiveTransportSamples({ generation, seq }, decode) {
      const payload = decode();
      if (!payload) {
        throw new Error('Unreadable sample range');
      }
      accept(encodePaintInput(payload, generation, seq), true);
    }
  });
  let seq = 0;
  const wire = (command: Parameters<typeof encodePaintInput>[0]) => encodePaintInput(command, 15, ++seq);
  input.receive({
    ...wire({ type: 'init', canvas: {} as OffscreenCanvas, size: { width: 1, height: 1 }, dpr: 1 }),
    sampleBuffer: sampleBuffer ?? ring.sampleBuffer
  });
  accept.mockClear();
  return { wire, ring, receive: input.receive, accept, input };
}

function packet(samples: Sample[], predicted?: Sample[]) {
  return predicted === undefined ? { type: 'samples' as const, samples } : { type: 'samples' as const, samples, predicted };
}

function sample(n: number): Sample {
  return { x: 0.125 + n, y: 2 ** 30 + n / 8, pressure: 0.1, time: 2 ** 40 + n / 4, pointerType: 'pen' };
}
