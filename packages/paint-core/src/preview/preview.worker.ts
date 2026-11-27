import type { PreviewPacket } from './protocol';
import { createPreviewRuntime } from './runtime';

const runtime = createPreviewRuntime();
let resident = new Map<number, Uint8Array>();
let pending = Promise.resolve();
self.onmessage = (event: MessageEvent<PreviewPacket>) => {
  pending = pending.then(async () => {
    const job = event.data;
    if (job.settings) {
      const used = new Map<number, Uint8Array>();
      for (const [id, bytes] of job.uploads ?? []) {
        resident.set(id, bytes);
      }
      job.configuration = JSON.parse(job.settings, (_key, value) => {
        if (value && typeof value === 'object' && 'previewBuffer' in value) {
          const bytes = resident.get(value.previewBuffer)!;
          used.set(value.previewBuffer, bytes);
          return bytes;
        }
        return value;
      });
      resident = used;
    }
    const reply = await runtime.run(job);
    self.postMessage(reply, { transfer: reply.type === 'image' ? [reply.bitmap] : [] });
  });
};
