import { expect, it, vi } from 'vitest';
import type { DebugProbeReply } from '../debugProtocol';
import { kernelRuntime } from '../../tests/fixtures/kernelRuntime';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import { createMemoryStorage } from '../composition/memoryStorage';
import type { PaintEvent } from '../protocol';
import type { HalfRounding } from '../layerStack';
import { createIntentClock } from '../intentLog/clock';
import { createDebugService } from './middleware/probes';

const writes = { idle: async () => {}, track: () => {} };

it('measures the device rounding for an inspect-pixel probe of a live renderer', async () => {
  const debugHalfRounding = vi.fn(async (): Promise<HalfRounding> => 'toward-zero');

  const { document } = await inspect({ lost: false, renderer: { debugHalfRounding } });

  expect(debugHalfRounding).toHaveBeenCalledOnce();
  expect(document).toMatchObject({ halfRounding: 'toward-zero', halfRoundingAssumed: false });
});

it('explains the document of a lost device without touching it, with the rounding assumed', async () => {
  const debugHalfRounding = vi.fn(async (): Promise<HalfRounding> => 'toward-zero');

  const { document } = await inspect({ lost: true, renderer: { debugHalfRounding } });

  expect(debugHalfRounding).not.toHaveBeenCalled();
  expect(document).toMatchObject({ halfRounding: 'nearest-even', halfRoundingAssumed: true });
});

it('falls back to the assumed rounding when the measurement fails, or there is no renderer to ask', async () => {
  const failing = vi.fn(() => Promise.reject(new Error('The device was destroyed.')));

  expect((await inspect({ lost: false, renderer: { debugHalfRounding: failing } })).document)
    .toMatchObject({ halfRounding: 'nearest-even', halfRoundingAssumed: true });
  expect((await inspect({ lost: false, renderer: undefined })).document)
    .toMatchObject({ halfRounding: 'nearest-even', halfRoundingAssumed: true });
});

it('expires the settlement deadline at 15 seconds on the injected clock', async () => {
  const time = createIntentClock();
  const post = vi.fn();
  const observersIdle = vi.fn(() => new Promise<void>(() => {}));
  const { kernel, runtime, host } = kernelRuntime(post, { clock: time.clock });
  runtime.frame.renderer = createRendererDouble();
  runtime.save.tileStore = await createMemoryStorage()('debug-deadline');
  runtime.observers.set('test', { changed() {}, receive() {}, dispose() {}, whenIdle: observersIdle });
  const service = createDebugService(host, { writes });
  service.enable(true);
  const result = service.probe({ type: 'debug-probe', requestId: 'deadline', probe: { kind: 'settle', persisted: false } });
  await vi.waitFor(() => expect(observersIdle).toHaveBeenCalledOnce());
  await time.advanceTo(14_999_999);
  expect(post.mock.lastCall?.[0]).toMatchObject({ type: 'debug-progress', phase: 'observers' });
  await time.advanceTo(15_000_000);
  await result;
  expect(post).toHaveBeenLastCalledWith({
    type: 'debug-probed', requestId: 'deadline', result: {
      ok: false, error: 'Paint settle probe timed out after 15000 ms waiting for document observers.'
    }
  });
  await kernel.terminate();
});

/** Runs one `inspect-pixel` probe against a document and a viewport double. */
async function inspect(viewport: { lost: boolean; renderer: { debugHalfRounding: () => Promise<HalfRounding> } | undefined }) {
  const posted: PaintEvent[] = [];
  const { kernel, runtime, host } = kernelRuntime((event) => posted.push(event));
  runtime.frame.renderer = viewport.renderer && createRendererDouble(viewport.renderer);
  runtime.frame.lost = viewport.lost;
  runtime.save.tileStore = await createMemoryStorage()('debug-inspect');
  const service = createDebugService(host, { writes });
  service.enable(true);

  await service.probe({
    type: 'debug-probe', requestId: 'r', probe: { kind: 'inspect-pixel', x: 1, y: 1 }
  });
  await kernel.terminate();

  const reply = posted.find((event) => event.type === 'debug-probed');
  if (reply?.type !== 'debug-probed' || !reply.result.ok) {
    throw new Error(`The probe failed: ${JSON.stringify(reply)}`);
  }

  const { provenance } = reply.result.value as Extract<DebugProbeReply, { kind: 'inspect-pixel' }>;
  return { document: provenance.repro.document };
}
