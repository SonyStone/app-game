import { expect, it } from 'vitest';
import { createDocument } from '../document';
import type { ShownLayer } from '../layerTree';
import { createStackMemory } from './stackMemory';

const keys = (names: string) => names.split('');

it('keeps the layers below the one that changes and starts the next frames from them', () => {
  const memory = createStackMemory();
  const layers = stack(5);
  expect(memory.plan('view', keys('abcde'), layers)).toEqual({ from: 0, keep: undefined });
  expect(memory.plan('view', keys('abcDe'), layers)).toEqual({ from: 0, keep: 3 });
  expect(memory.plan('view', keys('abcde'), layers)).toEqual({ from: 3, keep: undefined });
  expect(memory.plan('view', keys('abcDe'), layers)).toEqual({ from: 3, keep: undefined });
});

it('forgets the kept layers when one of them, the camera or the pixels change', () => {
  const memory = createStackMemory();
  const layers = stack(5);
  memory.plan('view', keys('abcde'), layers);
  memory.plan('view', keys('abcDe'), layers);
  expect(memory.plan('view', keys('aBcDe'), layers)).toEqual({ from: 0, keep: undefined });
  expect(memory.active).toBe(false);

  memory.plan('view', keys('aBcde'), layers);
  expect(memory.active).toBe(true);
  expect(memory.plan('moved', keys('aBcDe'), layers)).toEqual({ from: 0, keep: undefined });
  expect(memory.active).toBe(false);
});

it('extends the kept image when a layer further up changes', () => {
  const memory = createStackMemory();
  const layers = stack(6);
  memory.plan('view', keys('abcdef'), layers);
  memory.plan('view', keys('abCdef'), layers);
  expect(memory.plan('view', keys('abCdeF'), layers)).toEqual({ from: 2, keep: 5 });
  expect(memory.plan('view', keys('abCdef'), layers)).toEqual({ from: 5, keep: undefined });
});

it('never cuts a folder or a clipping run in two', () => {
  const outer = { id: 'outer', visible: true, opacity: 1, blend: 'normal', base: false } as const;
  const inner = { ...outer, id: 'inner', parent: outer };
  const cut = (change: Partial<Record<number, Partial<ShownLayer>>>, changed: number) => {
    const memory = createStackMemory();
    const layers = stack(6).map((layer, index) => ({ ...layer, ...change[index] }));
    memory.plan('view', keys('abcdef'), layers);
    return memory.plan('view', keys('abcdef').map((key, index) => (index === changed ? '!' : key)), layers).keep;
  };

  expect(cut({ 3: { clipping: true }, 4: { clipping: true } }, 4)).toBe(2);
  expect(cut({ 2: { group: outer }, 3: { group: inner }, 4: { group: outer } }, 4)).toBe(2);
  expect(cut({ 2: { group: outer }, 3: { group: outer } }, 4)).toBe(4);
  expect(cut({ 4: { clipping: true, clipGroup: outer }, 2: { group: outer }, 3: { group: outer } }, 4)).toBe(2);
  expect(cut({ 1: { clipping: true } }, 1)).toBeUndefined();
});

function stack(count: number): ShownLayer[] {
  return Array.from({ length: count }, () => createDocument().active);
}
