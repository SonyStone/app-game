import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryStorage } from '../composition/memoryStorage';
import { createDocument } from '../document';
import { documentHash } from '../tileHash';
import { TILE_BYTES } from '../tilePixels';
import { dirtyDocumentLayers } from './receiptDocument';
import { createReceiptHashes } from './middleware/receiptHashes';
import { systemClock } from './context';
import { createRuntimeTables } from './runtimeState';

afterEach(() => vi.useRealTimers());

it('reports reordered nodes, a reparented layer and changed group properties', () => {
  const document = createDocument();
  const base = document.active;
  document.changeLayer({ type: 'add' });
  const layer = document.active;
  document.changeLayer({ type: 'add-group' });
  const group = document.activeNode;
  const before = [base, layer, group];

  expect(dirtyDocumentLayers(before, [layer, base, group])).toEqual([layer.id, base.id]);
  expect(dirtyDocumentLayers(before, [base, { ...layer, parentId: group.id }, { ...group, opacity: 0.5 }]))
    .toEqual([layer.id, group.id]);
});

it('includes a group and its mask when the mask is attached, detached, or deleted with the group', () => {
  const document = createDocument();
  document.changeLayer({ type: 'add-group' });
  const group = document.activeId;
  const unmasked = document.nodes;
  document.changeLayer({ type: 'add-mask', id: group });
  const masked = document.nodes;
  const mask = document.activeNode.mask!.id;
  document.changeLayer({ type: 'update-mask', id: group, patch: { enabled: false } });

  expect(dirtyDocumentLayers(unmasked, masked)).toEqual([group, mask]);
  expect(dirtyDocumentLayers(masked, unmasked)).toEqual([group, mask]);
  expect(dirtyDocumentLayers(masked, document.nodes)).toEqual([mask]);
  expect(dirtyDocumentLayers(masked, masked.filter(({ id }) => id !== group))).toEqual([group, mask]);
});

it('compares immutable tile versions in replacement planes', () => {
  const document = createDocument();
  document.changeLayer({ type: 'add-mask', id: document.activeId });
  const layer = document.active;
  const mask = layer.mask!;
  const changedLayer = { ...layer, tiles: new Map([['0,0', new Uint8Array(TILE_BYTES)]]) };
  const changedMask = { ...mask, tiles: new Map([['1,0', new Uint8Array(16)]]) };
  const before = [{ ...layer, mask: changedMask }];
  const after = [{ ...changedLayer, mask }];

  expect(dirtyDocumentLayers(before, after, [], true)).toEqual([layer.id, mask.id]);
  expect(dirtyDocumentLayers(after, [{ ...after[0]!, tiles: new Map(changedLayer.tiles) }], [], true)).toEqual([]);
});

it.each([1, 2] as const)('captures receipt hashes with the v%i document hash recipe', async (version) => {
  vi.useFakeTimers();
  const { hashes, document, store } = await startHashes(version);
  try {
    document.setFeature('symmetry', { mode: 'radial' });
    const pending = hashes.capture()!();
    await vi.advanceTimersByTimeAsync(1);
    const state = {
      nodes: document.nodes, activeId: document.activeId, maskTarget: false,
      linearBlending: document.linearBlending(), features: document.features
    };
    await expect(pending).resolves.toBe(await documentHash({ ...state, version }, store.read));
  } finally {
    await store.close();
  }
});

it('cancels deferred receipt timers, unpins their tiles and rejects later captures on teardown', async () => {
  vi.useFakeTimers();
  const { hashes, read, lifetime, store } = await startHashes();
  const pending = hashes.capture()!();
  expect(vi.getTimerCount()).toBe(1);
  expect([...hashes.tiles()]).toHaveLength(2);
  lifetime.active = false;
  hashes.cancel();

  expect(vi.getTimerCount()).toBe(0);
  await expect(pending).rejects.toThrow('Receipt hashing stopped with the runtime.');
  expect([...hashes.tiles()]).toEqual([]);
  expect(hashes.capture()).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  await store.close();
});

it('stops reading the remaining receipt tiles when teardown happens during a read', async () => {
  vi.useFakeTimers();
  const { hashes, read, lifetime, store } = await startHashes();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  read.mockImplementationOnce(async (tile) => {
    const bytes = await store.read(tile);
    await held;
    return bytes;
  });
  const pending = hashes.capture()!();
  const cancelled = expect(pending).rejects.toThrow('Receipt hashing stopped with the runtime.');
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledOnce();

  lifetime.active = false;
  hashes.cancel();
  await store.close();
  release();
  await cancelled;
  expect(read).toHaveBeenCalledOnce();
});

/** Uses cold references so the receipt has to consult the store for each tile. */
async function startHashes(version?: 1 | 2) {
  const document = createDocument();
  const store = await createMemoryStorage()('receipt-hashes');
  document.commit(['0,0', '1,0'].map((key) => ({
    layerId: document.activeId, key, before: undefined, after: new Uint8Array(TILE_BYTES).fill(255)
  })));
  document.persist(store.capture);
  const read = vi.fn(store.read);
  const lifetime = { active: true };
  const { save } = createRuntimeTables(1, document, systemClock);
  save.tileStore = { ...store, read };
  const hashes = createReceiptHashes({ document, save, lifetime, clock: systemClock }, version);
  hashes.enable(true);
  return { hashes, document, read, lifetime, store };
}
