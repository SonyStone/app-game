import { createRoot } from 'solid-js';
import { expect, it } from 'vitest';
import { builtInPresets } from '../brush-library';
import { createBrushFieldWrites } from './brushFieldWrites';
import { mergeDraft, mergeRestoredTools } from './brushMerge';
import { initialState, sharedSizeOwner } from './brushToolState';

it('keeps newer slot sizes and preset fields while taking untouched settings from storage', () => {
  const writes = createRoot(() => createBrushFieldWrites());
  const at = writes.dispatch('restore');
  const staged = initialState();
  const state = initialState();
  state.sharedSize = true;
  const id = staged.slots.brush.preset;
  staged.slots.brush.brush.size = 47;
  staged.slots.brush.brush.opacity = 0.6;
  state.slots.brush.brush.opacity = 0.2;
  state.slots.brush.brush.hardness = 0.85;
  state.slots.eraser.brush.size = 93;
  writes.write(sharedSizeOwner('brush'), ['size'], 'board');
  writes.write(id, ['opacity'], 'studio');
  const before = structuredClone({ staged, state });

  const merged = mergeRestoredTools(staged, { state, published: {} }, at, writes,
    (key) => builtInPresets.find((preset) => preset.id === key), () => undefined);

  expect(merged.slots.brush.brush).toMatchObject({ size: 47, opacity: 0.6, hardness: 0.85 });
  expect(merged.slots.eraser.brush.size).toBe(93);
  expect({ staged, state }).toEqual(before);
});

it('rechecks nested document writes after asset resolution without claiming fields early', () => {
  const writes = createRoot(() => createBrushFieldWrites());
  const at = writes.dispatch('restore');
  const ours = '{"tip":{"size":10},"flow":0.7}';
  const saved = '{"tip":{"size":30},"flow":0.4}';
  const merge = () => mergeDraft(writes, 'ink', ours, saved, at);

  expect(merge()?.text).toBe(saved);
  expect(writes.latest('ink')).toBeUndefined();
  writes.write('ink', ['/tip'], 'studio');
  expect(JSON.parse(merge()!.text)).toEqual({ tip: { size: 10 }, flow: 0.4 });
  writes.write('ink', ['document'], 'board');
  expect(merge()).toBeUndefined();
});
