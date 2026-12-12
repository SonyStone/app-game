import { expect, it } from 'vitest';
import { createStrokeFrameBudget } from './strokeFrameBudget';

it('bounds fast submissions and shortens batches under sustained GPU pressure', () => {
  const budget = createStrokeFrameBudget();
  const initial = checkpoints();
  expect(initial).toBeLessThanOrEqual(64);
  budget.presented(12);
  expect(checkpoints()).toBeLessThan(initial);
  for (let i = 0; i < 30; i++) {
    budget.presented(20);
  }

  const stalled = checkpoints();
  expect(stalled).toBeGreaterThan(1);
  budget.presented(4);
  expect(checkpoints()).toBe(stalled);
  budget.presented(0);
  expect(checkpoints()).toBeGreaterThan(stalled);

  function checkpoints() {
    for (let count = 1; count <= 64; count++) {
      if (budget.due(0)) {
        return count;
      }
    }

    throw new Error('No progress frame within the submission limit');
  }
});

it('leaves time for cold view uploads on first contact, then restores the full interval', () => {
  const budget = createStrokeFrameBudget();
  expect(budget.due(0.5)).toBe(false);
  expect(budget.due(1)).toBe(true);
  budget.presented(0);

  expect(budget.due(15)).toBe(false);
  expect(budget.due(16)).toBe(true);
  budget.presented(0);
  expect(budget.due(0)).toBe(false);
});

it('accounts for coarse stamps before CPU time reaches the frame interval', () => {
  const budget = createStrokeFrameBudget();
  expect(budget.due(0, 32)).toBe(false);
  expect(budget.due(0, 32)).toBe(true);
  budget.presented(0);
  expect(budget.due(2, 32)).toBe(false);
});
