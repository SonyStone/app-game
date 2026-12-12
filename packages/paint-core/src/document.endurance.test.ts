import { expect, it } from 'vitest';
import { createDocument, MAX_DOCUMENT_BYTES, MAX_DOCUMENT_TILES } from './document';
import { TILE_BYTES, type TileData } from './tilePixels';

it('edits one paged tile at capacity without reading the size of unrelated tiles', () => {
  const document = createDocument({ paged: true });
  const layer = document.activeLayer!;
  const tiles = new Map<string, TileData>();
  let reads = 0;
  for (let index = 0; index < MAX_DOCUMENT_TILES; index++) {
    tiles.set(`${index % 256},${Math.floor(index / 256)}`, {
      storageId: String(index),
      get byteLength() {
        if (index !== 0) {
          reads++;
        }
        return TILE_BYTES;
      }
    });
  }
  document.replace([{ ...layer, tiles }], layer.id);

  reads = 0;
  const after = { storageId: 'replacement', byteLength: 32 };
  document.commit([{ layerId: layer.id, key: '0,0', before: tiles.get('0,0'), after }]);
  expect(reads).toBe(0);
  expect(document.state()).toMatchObject({
    tileCount: MAX_DOCUMENT_TILES,
    pixelBytes: (MAX_DOCUMENT_TILES - 1) * TILE_BYTES + 32
  });

  expect(() => document.commit([{ layerId: layer.id, key: '-1,0', before: undefined, after }])).toThrow(/budget/);
  expect(document.undoSteps()).toHaveLength(1);
  document.undo();
  expect(document.state().pixelBytes).toBe(MAX_DOCUMENT_TILES * TILE_BYTES);
});

it('keeps the resident byte budget on both strokes and layer duplication', () => {
  const document = createDocument();
  const layer = document.active;
  const tiles = new Map<string, TileData>();
  for (let i = 0; i < MAX_DOCUMENT_BYTES / TILE_BYTES; i++) {
    tiles.set(`${i},0`, { storageId: String(i), byteLength: TILE_BYTES });
  }
  document.replace([{ ...layer, tiles }], layer.id);

  const after = { storageId: 'overflow', byteLength: 32 };
  expect(() => document.commit([{ layerId: layer.id, key: '-1,0', before: undefined, after }])).toThrow(/budget/);
  expect(() => document.changeLayer({ type: 'duplicate', id: layer.id })).toThrow(/budget/);
  expect(document.state().pixelBytes).toBe(MAX_DOCUMENT_BYTES);
  expect(document.undo()).toBeUndefined();
});

it('bounds live versions across 10,000 edits, undo, redo and branching from an older state', () => {
  const document = createDocument({ paged: true });
  const layerId = document.activeLayer!.id;
  const current = () => document.activeLayer!.tiles.get('0,0');
  const write = (storageId: string) => document.commit([{
    layerId, key: '0,0', before: current(), after: { storageId, byteLength: TILE_BYTES }
  }]);

  write('source');
  document.selectHistorySource(document.state().historyCurrentId);
  for (let i = 1; i <= 10_000; i++) {
    write(String(i));
    if (i % 1000 === 0) {
      expect(document.historyBytes).toBe(200 * TILE_BYTES);
      expect(new Set(document.snapshots()).size).toBe(102);
    }
  }

  for (let step = 0; step < 100; step++) {
    document.undo();
  }
  expect(document.undo()).toBeUndefined();
  expect(current()).toMatchObject({ storageId: '9900' });
  document.redo();
  expect(current()).toMatchObject({ storageId: '9901' });
  write('branch');
  expect(document.redo()).toBeUndefined();
  expect(document.historyBytes).toBe(4 * TILE_BYTES);
  expect(document.historySourceLayer(layerId)?.tiles.get('0,0')).toMatchObject({ storageId: 'source' });
  expect(new Set(document.snapshots()).size).toBe(4);
});
