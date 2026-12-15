import { describe, expect, it } from 'vitest';
import { fuzzyScore, matchIndices, rankByQuery } from './fuzzy';

const items = [
  { title: 'New layer', keywords: 'create add' },
  { title: 'Lasso', keywords: 'selection' },
  { title: 'Eraser', keywords: 'rubber' }
];

describe('Paint fuzzy ranking', () => {
  it('handles title prefixes, initial letters, synonyms and empty input', () => {
    expect(rankByQuery('las', items)).toEqual([items[1]]);
    expect(rankByQuery('nl', items)).toEqual([items[0]]);
    expect(rankByQuery('rubber', items)).toEqual([items[2]]);
    expect(rankByQuery('  ', items)).toEqual(items);
    expect(rankByQuery('xyz', items)).toEqual([]);
  });

  it('requires every word, falling back to some words only when no complete match exists', () => {
    expect(rankByQuery('new lay', items)).toEqual([items[0]]);
    expect(rankByQuery('new xyz', items)).toEqual([items[0]]);
    expect(rankByQuery('new layer', [...items, { title: 'New page' }])).toEqual([items[0]]);
  });

  it('rewards contiguous and word-start matches, penalizes keywords and keeps ties stable', () => {
    expect(fuzzyScore('lay', 'New layer')!).toBeGreaterThan(fuzzyScore('nlr', 'New layer')!);
    expect(fuzzyScore('ea', 'Paint brush gradient')).toBeUndefined();
    const ties = [{ title: 'Layer A' }, { title: 'Layer B' }, { title: 'Other', keywords: 'layer' }];
    expect(rankByQuery('layer', ties)).toEqual(ties);
    expect(rankByQuery('layer', [{ title: 'Add layer' }, { title: 'Layer' }])[0]?.title).toBe('Layer');
  });
});

it('highlights the scored title path, merges overlapping words and leaves keyword matches unmarked', () => {
  expect(matchIndices('LAY', 'New layer')).toEqual([4, 5, 6]);
  expect(matchIndices('nl', 'New layer')).toEqual([0, 4]);
  expect(matchIndices('new ne', 'New layer')).toEqual([0, 1, 2]);
  expect(matchIndices('rubber', 'Eraser')).toEqual([]);
  expect(matchIndices('ea', 'Paint brush gradient')).toEqual([]);
  expect(matchIndices('', 'New layer')).toEqual([]);
});
