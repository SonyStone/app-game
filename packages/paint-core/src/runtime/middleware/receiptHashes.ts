import type { PaintDocument, PaintStorage } from '../../composition/contracts';
import { planes, type DocumentNode } from '../../document';
import { documentHash } from '../../tileHash';
import { systemClock, type RuntimeClock } from '../context';

/** Captures hash input before the next command can mutate its tile maps. Version 1 matches legacy replay probes. */
export function createReceiptHashes(
  document: PaintDocument,
  store: () => PaintStorage | undefined,
  lifetime: { readonly active: boolean },
  clock: RuntimeClock = systemClock,
  version: 1 | 2 = 2
) {
  let enabled = false;
  let cancelled = false;
  const pending = new Set<readonly DocumentNode[]>();
  const timers = new Map<ReturnType<typeof clock.setTimeout>, () => void>();
  return {
    enable(value: boolean) { enabled = value; },
    /** Releases the deferred tasks so they can unpin their tiles without reading from storage. */
    cancel() {
      cancelled = true;
      for (const [timer, resolve] of timers) {
        clock.clearTimeout(timer);
        resolve();
      }

      timers.clear();
    },
    capture() {
      const storage = store();
      if (!enabled || cancelled || !lifetime.active || !storage) {
        return;
      }

      const state = {
        nodes: document.nodes.map(copyNode),
        activeId: document.activeId,
        maskTarget: document.activeTarget.type === 'mask',
        linearBlending: document.linearBlending(),
        features: document.features,
        version
      };
      pending.add(state.nodes);
      return async () => {
        try {
          checkActive();
          // Hashing resident pixels can be CPU-heavy too. Let the command and its reply finish first.
          await new Promise<void>((resolve) => {
            const timer = clock.setTimeout(() => {
              timers.delete(timer);
              resolve();
            }, 0);
            timers.set(timer, resolve);
          });
          checkActive();
          return await documentHash(state, (tile) => {
            checkActive();
            return storage.read(tile);
          });
        } finally {
          pending.delete(state.nodes);
        }
      };
    },
    /** Keep versions reachable until an asynchronous debug hash finishes reading them. */
    *tiles() {
      for (const nodes of pending) {
        for (const tiles of planes(nodes).values()) {
          yield* tiles.values();
        }
      }
    }
  };

  function checkActive() {
    if (cancelled || !lifetime.active) {
      throw new Error('Receipt hashing stopped with the runtime.');
    }
  }
}

function copyNode(node: DocumentNode): DocumentNode {
  const mask = node.mask && { ...node.mask, tiles: new Map(node.mask.tiles) };
  return node.kind === 'group' ? { ...node, mask } : { ...node, mask, tiles: new Map(node.tiles) };
}
