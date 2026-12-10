import { expect, it, vi } from 'vitest';
import type { DebugProbeReply } from '../debugProtocol';
import { createDocument } from '../document';
import type { PaintEvent } from '../protocol';
import type { HalfRounding } from '../layerStack';
import { createIntentClock } from '../intentLog/clock';
import { systemClock } from './context';
import { createDebugService } from './middleware/probes';

type Dependencies = Parameters<typeof createDebugService>[1];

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
  const service = createDebugService(
    { document: createDocument(), post, clock: time.clock } as unknown as Parameters<typeof createDebugService>[0],
    {
      viewport: { renderer: { submitted: async () => {} }, frameFence: { redraw: false } },
      storage: { store: {} },
      isDrawing: () => false,
      observersIdle
    } as unknown as Dependencies
  );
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
});

/** Runs one `inspect-pixel` probe against a document and a viewport double. */
async function inspect(viewport: { lost: boolean; renderer: { debugHalfRounding: () => Promise<HalfRounding> } | undefined }) {
  const document = createDocument();
  const posted: PaintEvent[] = [];
  const service = createDebugService(
    { document, post: (event: PaintEvent) => posted.push(event), failure: vi.fn(), transactions: { active: undefined }, clock: systemClock } as never,
    {
      viewport,
      storage: { store: { read: async (tile: Uint8Array) => tile } },
      shownLayers: () => [],
      isDrawing: () => false,
      isEditingSelection: () => false,
      writes: { idle: async () => {}, track: () => {} },
      observersIdle: async () => undefined
    } as unknown as Dependencies
  );
  service.enable(true);

  await service.probe({
    type: 'debug-probe', requestId: 'r', probe: { kind: 'inspect-pixel', x: 1, y: 1 }
  });

  const reply = posted.find((event) => event.type === 'debug-probed');
  if (reply?.type !== 'debug-probed' || !reply.result.ok) {
    throw new Error(`The probe failed: ${JSON.stringify(reply)}`);
  }

  const { provenance } = reply.result.value as Extract<DebugProbeReply, { kind: 'inspect-pixel' }>;
  return { document: provenance.repro.document };
}
