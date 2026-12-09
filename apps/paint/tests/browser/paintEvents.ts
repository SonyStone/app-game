import type { PaintConnectionEvent } from '@app-game/paint-core/protocol';
import { within } from '../waits';

/**
 * Event waits shared by the browser checks. Pass `receive` to each new transport. A wait resolves on the next
 * matching event, rejects on an engine or transport error, and times out after `waitLimitMs`.
 */
export function createPaintEvents() {
  const listeners = new Set<(event: PaintConnectionEvent) => void>();
  const deliver = (event: PaintConnectionEvent) => [...listeners].forEach((receive) => receive(event));

  /** Next event satisfying `matches`. */
  const waitFor = (matches: (event: PaintConnectionEvent) => boolean, description = 'a matching event') => {
    let receive!: (event: PaintConnectionEvent) => void;
    const event = new Promise<PaintConnectionEvent>((resolve, reject) => {
      receive = (event) => {
        if (event.type === 'error') {
          reject(new Error(event.message));
        } else if (matches(event)) {
          resolve(event);
        }
      };
    });
    listeners.add(receive);
    return within(event, `Paint verification timed out waiting for ${description}`).finally(() =>
      listeners.delete(receive)
    );
  };

  return {
    receive: deliver,
    waitFor,
    /** Next event of `type` that `accept` (if given) approves. */
    wait<T extends PaintConnectionEvent['type']>(type: T, accept?: (event: Extract<PaintConnectionEvent, { type: T }>) => boolean) {
      return waitFor(
        (event) => event.type === type && (!accept || accept(event as Extract<PaintConnectionEvent, { type: T }>)),
        type
      ) as Promise<Extract<PaintConnectionEvent, { type: T }>>;
    }
  };
}
