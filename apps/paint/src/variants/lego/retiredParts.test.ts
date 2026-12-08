// @vitest-environment jsdom
import { createRoot } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { settingsKeys, settingsStore } from '../../shared/settings/settingsStore';
import { putPanel } from './board';
import { createBoard } from './createBoard';
import { createKits } from './kits';

const retired = {
  id: 'saved-strip',
  kind: 'layers:strip-prototype',
  cell: { column: 3, row: 2 },
  span: { columns: 4, rows: 12 },
  looks: { '4x12': 'wide' }
};

let dispose: () => void;
afterEach(() => {
  dispose();
  localStorage.clear();
});

it('preserves a retired strip when another panel moves and the board is saved', () => {
  const key = settingsKeys.workspace.board;
  const panels = [
    { id: 'layers', at: { x: 0, y: 0 }, parts: [retired] },
    {
      id: 'tools',
      at: { x: 0.2, y: 0.4 },
      parts: [{ id: 'undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
    }
  ];
  settingsStore.writeRaw(key, JSON.stringify({ version: 5, board: { panels } }));
  const board = createRoot((stop) => {
    dispose = stop;
    return createBoard();
  });

  const moved = { ...board.latest().panels[1]!, at: { x: 0.7, y: 0.5 } };
  board.set(putPanel(board.latest(), moved));
  expect(JSON.parse(settingsStore.readRaw(key)!).board.panels).toEqual([panels[0], { ...panels[1], at: moved.at }]);
});

it('preserves a retired strip when its saved kit is renamed', () => {
  const key = settingsKeys.workspace.kits;
  const kit = { id: 'saved-kit', name: 'Layers', parts: [retired], owned: [] };
  settingsStore.writeRaw(key, JSON.stringify({ version: 5, kits: [kit] }));
  const kits = createRoot((stop) => {
    dispose = stop;
    return createKits();
  });

  kits.rename(kit.id, 'Layer tools');
  expect(JSON.parse(settingsStore.readRaw(key)!).kits).toEqual([{ ...kit, name: 'Layer tools' }]);
});
