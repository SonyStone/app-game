import { createRoot } from 'solid-js';
import { expect, it } from 'vitest';
import { createBrushFieldWrites } from './brushFieldWrites';

const writes = () => createRoot(() => createBrushFieldWrites());

it('lets a write of an object, or of the whole document, overtake the fields within it, and the reverse', () => {
  const ledger = writes();
  const leaf = ledger.write('ink', ['/definition/dual/tip/size'], 'studio')!;
  const other = ledger.write('ink', ['/definition/flow'], 'studio')!;
  ledger.write('ink', ['/definition/dual'], 'board');
  expect(ledger.holds('ink', '/definition/dual/tip/size', leaf)).toBe(false);
  expect(ledger.holds('ink', '/definition/flow', other)).toBe(true);

  const removal = ledger.write('ink', ['/definition/texture'], 'studio')!;
  ledger.write('ink', ['/definition/texture/depth'], 'board');
  expect(ledger.holds('ink', '/definition/texture', removal)).toBe(false);

  ledger.write('ink', ['document'], 'board');
  expect(ledger.holds('ink', '/definition/flow', other)).toBe(false);
  expect(ledger.overtakes('ink', 'flow', other)).toBe(false);
});

it('merges an asynchronous result only into fields nothing wrote after it was dispatched', () => {
  const ledger = writes();
  ledger.write('ink', ['size'], 'board');
  const dispatched = ledger.dispatch('engine');
  ledger.write('ink', ['flow', '/definition/dual'], 'board');
  expect(ledger.merge('ink', ['size', 'flow', 'opacity', '/definition/dual/mode'], dispatched)).toEqual([
    'size',
    'opacity'
  ]);
  // Merging the same result again takes nothing: its fields hold its version already.
  expect(ledger.merge('ink', ['size'], dispatched)).toEqual([]);
});
