import { describe, expect, it } from 'vitest';
import { findLayer, initialTree, moveLayers } from './tree';

describe('outline model moves', () => {
  it('rejects self and descendant destinations without removing a subtree', () => {
    const root = initialTree();
    findLayer(root, 'artwork')!.children.push({ key: 'nested', name: 'Nested', type: 'group', children: [] });
    const before = structuredClone(root);
    expect(moveLayers(root, ['artwork'], { parent: 'artwork', before: null })).toBe(false);
    expect(moveLayers(root, ['artwork'], { parent: 'nested', before: null })).toBe(false);
    expect(root).toEqual(before);
  });

  it('moves a parent only once when its child is also selected', () => {
    const root = initialTree();
    expect(moveLayers(root, ['ink', 'artwork'], { parent: 'archive', before: null })).toBe(true);
    expect(findLayer(root, 'archive')!.children.map((node) => node.key)).toEqual(['artwork']);
    expect(findLayer(root, 'artwork')!.children.map((node) => node.key)).toEqual(['ink', 'shade']);
  });

  it('keeps document order and validates anchors before removing sources', () => {
    const root = initialTree();
    expect(moveLayers(root, ['shade', 'ink'], { parent: 'archive', before: null })).toBe(true);
    expect(findLayer(root, 'archive')!.children.map((node) => node.key)).toEqual(['ink', 'shade']);
    const before = structuredClone(root);
    expect(moveLayers(root, ['paper'], { parent: 'archive', before: 'missing' })).toBe(false);
    expect(root).toEqual(before);
  });
});
