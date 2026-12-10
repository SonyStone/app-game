import type { PaintStorage } from '../composition/contracts';
import { planes, type DocumentNode, type TileChange, type createDocument } from '../document';
import { documentHash } from '../tileHash';
import { paintDebugEnabled } from '../paintDebugEnabled';
import { systemClock, type RuntimeClock } from './context';

/** Captures hash input before the next command can mutate its tile maps. Version 1 matches legacy replay probes. */
export function createReceiptHashes(
  document: ReturnType<typeof createDocument>,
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
      if (!paintDebugEnabled || !enabled || cancelled || !lifetime.active || !storage) {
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

/** Includes changed properties and order, along with the affected pixel or mask planes. */
export function dirtyDocumentLayers(
  before: readonly DocumentNode[],
  after: readonly DocumentNode[],
  changes: readonly Pick<TileChange, 'layerId'>[] = [],
  replacing = false
): string[] {
  const dirty = new Set(changes.map(({ layerId }) => layerId));
  if (before !== after) {
    const previous = new Map(before.map((node) => [node.id, node]));
    const next = new Map(after.map((node) => [node.id, node]));
    const previousOrder = before.filter(({ id }) => next.has(id));
    const nextOrder = after.filter(({ id }) => previous.has(id));
    for (const [index, node] of nextOrder.entries()) {
      if (previousOrder[index]?.id !== node.id) {
        dirty.add(node.id);
      }
    }

    for (const node of after) {
      if (!sameProperties(previous.get(node.id), node)) {
        dirty.add(node.id);
      }
      const oldMask = previous.get(node.id)?.mask;
      if (oldMask?.id !== node.mask?.id) {
        dirty.add(node.id);
        if (oldMask) {
          dirty.add(oldMask.id);
        }
      }
      if (node.mask && !sameProperties(oldMask, node.mask)) {
        dirty.add(node.mask.id);
      }
    }
    for (const node of before) {
      if (!next.has(node.id)) {
        dirty.add(node.id);
        if (node.mask) {
          dirty.add(node.mask.id);
        }
      }
    }
  }

  if (replacing) {
    const previous = planes(before);
    for (const [id, tiles] of planes(after)) {
      const old = previous.get(id);
      if (!old || old.size !== tiles.size || [...tiles].some(([key, tile]) => old.get(key) !== tile)) {
        dirty.add(id);
      }
    }
  }

  return [...dirty];
}

function copyNode(node: DocumentNode): DocumentNode {
  const mask = node.mask && { ...node.mask, tiles: new Map(node.mask.tiles) };
  return node.kind === 'group' ? { ...node, mask } : { ...node, mask, tiles: new Map(node.tiles) };
}

function sameProperties(before: object | undefined, after: object) {
  if (before === after) {
    return true;
  }
  if (!before) {
    return false;
  }

  const properties = (value: object) => Object.entries(value).filter(([key]) => key !== 'tiles' && key !== 'mask');
  const prior = new Map(properties(before));
  const latter = properties(after);
  return prior.size === latter.length && latter.every(([key, value]) => prior.get(key) === value);
}
