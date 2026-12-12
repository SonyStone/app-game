import { expect, it, vi } from 'vitest';
import { builtInPresets } from '../brush-library';
import { initialState } from './brushToolState';
import { readBrushTools, storedBrushTools } from './brushToolStorage';

it('restores published slot settings without loading presets used only by remembered changes', async () => {
  const state = initialState();
  state.slots.brush.brush.size = 37;
  state.changes.unused = { size: 52 };
  const find = (id: string) => builtInPresets.find((preset) => preset.id === id);
  const load = vi.fn(async (id: string) => find(id));
  const saved = storedBrushTools(state, {}, find);

  const { restored } = await readBrushTools({
    library: { find, load },
    storage: { readState: async () => saved }
  });

  expect(load.mock.calls.map(([id]) => id).sort()).toEqual([state.slots.brush.preset, state.slots.eraser.preset].sort());
  expect(restored?.published.brush?.size).toBe(37);
  expect(restored?.state.changes.unused).toEqual({ size: 52 });
});
