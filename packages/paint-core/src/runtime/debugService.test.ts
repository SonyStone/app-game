import { expect, it, vi } from 'vitest';
import type { DebugProbeReply } from '../debugProtocol';
import { createDocument } from '../document';
import type { PaintEvent } from '../protocol';
import type { HalfRounding } from '../layerStack';
import { systemClock } from './context';
import { createDebugService } from './debugService';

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
