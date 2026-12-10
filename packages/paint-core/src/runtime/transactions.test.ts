import { expect, it, vi } from 'vitest';
import type { EditMilestone, EditReceipt } from '../protocol';
import { createEditLifecycle } from './lifecycle';
import { createEditTransactions } from './transactions';

it.each(['commit', 'rollback', 'block'] as const)('resolves %s for the active transaction in one place', async (policy) => {
  const receipts: EditReceipt[] = [];
  const transactions = createEditTransactions({ revision: () => 4, post: (receipt) => receipts.push(receipt) });
  const first = transactions.start('edit', 'first', policy);
  const commit = vi.fn();
  const rollback = vi.fn();
  transactions.activate(first, { commit, rollback });

  const startLayer = transactions.run('layer', async (op) => {
    expect(() => transactions.activate(op, { rollback })).toThrow('still active');
    await transactions.interrupt('selection');
    transactions.activate(op, { rollback });
    op.complete('committed', ['layer-1']);
  }, 'second');

  if (policy === 'block') {
    await expect(startLayer).rejects.toThrow('Finish the active edit');
    expect(transactions.current('edit')).toBe(first);
    expect(receipts).toHaveLength(0);
    first.complete('committed');
    expect(receipts[1]).toMatchObject({ status: 'rejected', requestId: 'second', reason: expect.stringContaining('selection') });
  } else {
    await startLayer;
    expect(receipts[0]).toMatchObject({ status: policy === 'commit' ? 'committed' : 'rolled-back', reason: 'selection' });
    expect(receipts[1]).toMatchObject({ status: 'committed', revision: 4, dirtyLayers: ['layer-1'] });
  }

  expect(commit).toHaveBeenCalledTimes(policy === 'commit' ? 1 : 0);
  expect(rollback).toHaveBeenCalledTimes(policy === 'rollback' ? 1 : 0);
  expect(receipts.map(({ opId }) => opId)).toEqual([1, 2]);
  expect(transactions.current('edit')).toBeUndefined();
  expect(transactions.current('layer')).toBeUndefined();
});

it('leaves an edit preview open for a layer command until the command changed the tree', async () => {
  const receipts: EditReceipt[] = [];
  const transactions = createEditTransactions({ revision: () => 4, post: (receipt) => receipts.push(receipt) });
  const preview = transactions.start('edit', undefined, 'rollback');
  const rollback = vi.fn();
  transactions.activate(preview, { rollback });

  await transactions.interrupt('layer');
  expect(transactions.current('edit')).toBe(preview);

  await transactions.interrupt('layer-changed');
  expect(rollback).toHaveBeenCalledWith('layer-changed');
  expect(receipts).toMatchObject([{ opId: 1, status: 'rolled-back', reason: 'layer-changed' }]);
});

it('publishes captured revisions in operation order even when a later hash resolves first', async () => {
  const receipts: EditReceipt[] = [];
  const milestones: EditMilestone[] = [];
  let revision = 1;
  let finishFirst!: (hash: string) => void;
  const firstHash = new Promise<string>((resolve) => { finishFirst = resolve; });
  const secondHash = vi.fn(async () => 'after');
  const transactions = createEditTransactions({
    revision: () => revision,
    lifecycle: createEditLifecycle({
      enabled: true,
      admission: { generation: 3, get dispatchSeq() { return revision + 1; } },
      post: (event) => milestones.push(event)
    }),
    prepareReceipt(receipt) {
      const hash = revision === 1 ? () => firstHash : secondHash;
      return Promise.resolve().then(hash).then((documentHash) => ({ ...receipt, documentHash }));
    },
    post: (receipt) => receipts.push(receipt)
  });

  transactions.start('stroke').complete('committed');
  transactions.start('edit').skip();
  revision = 2;
  transactions.start('layer').complete('committed');
  expect(milestones.map(({ opId, milestone }) => [opId, milestone])).toEqual([
    [1, 'accepted'], [1, 'committed'], [3, 'accepted'], [3, 'committed']
  ]);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(secondHash).toHaveBeenCalledOnce();
  expect(receipts).toEqual([]);
  expect(milestones.at(-1)).toMatchObject({ generation: 3, ingressSeq: 3, opId: 3, milestone: 'hashed' });

  finishFirst('before');
  await transactions.whenReceiptsReady();
  expect(milestones.at(-1)).toMatchObject({ generation: 3, ingressSeq: 2, opId: 1, milestone: 'hashed' });
  expect(receipts).toEqual([
    { opId: 1, kind: 'stroke', status: 'committed', revision: 1, documentHash: 'before', dirtyLayers: [] },
    { opId: 3, kind: 'layer', status: 'committed', revision: 2, documentHash: 'after', dirtyLayers: [] }
  ]);
});

it('allows an open preview but identifies a forgotten transaction at the receipt fence', async () => {
  const transactions = createEditTransactions({ revision: () => 0, post: vi.fn() });
  const preview = transactions.start('edit', undefined, 'rollback');
  transactions.activate(preview, { rollback: vi.fn() });
  const forgotten = transactions.start('layer');
  transactions.start('history').complete('rejected');
  await expect(transactions.whenReceiptsReady()).rejects.toThrow('Edit transaction 2 did not complete or skip.');

  forgotten.skip();
  await transactions.whenReceiptsReady();
  await transactions.interrupt('dispose');
  await transactions.whenReceiptsReady();
});
