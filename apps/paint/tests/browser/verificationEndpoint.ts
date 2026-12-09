import type { PaintEvent } from '@app-game/paint-core/protocol';
import type { EngineCommand } from '../../src/features/engine/openPaintTransport';
import { openHarnessEngine } from './openHarnessEngine';
import { createPaintEvents } from './paintEvents';

/** Uses the production transports with correlated ordered replies and bounded waits. */
export async function openVerificationEndpoint(main: boolean, storageName: string) {
  const events = createPaintEvents();
  const { wait } = events;
  let closed = false;
  const endpoint = openHarnessEngine(main ? 'main' : 'worker', {
    size: { width: 256, height: 256 }, dpr: 1, storageName
  }, events.receive);
  const command = <T extends PaintEvent['type']>(message: EngineCommand, type: T) => {
    const result = wait(type);
    endpoint.send(message);
    return result;
  };
  try {
    await wait('ready');
  } catch (error) {
    endpoint.close();
    throw error;
  }
  return {
    wait,
    command,
    post: endpoint.send,
    async close() {
      if (closed) return;
      closed = true;
      try {
        await command({ type: 'dispose' }, 'disposed');
      } finally {
        endpoint.close();
      }
    }
  };
}
