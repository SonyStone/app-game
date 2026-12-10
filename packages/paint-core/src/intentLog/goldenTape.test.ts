// @vitest-environment node
import { createBrushResources } from '@app-game/abr-paint/resources';
import { maskUndoRefreeze } from '../../tests/fixtures/maskUndoBaseline';
import { afterEach, expect, it, vi } from 'vitest';
import { createRendererDouble } from '../../tests/fixtures/rendererDouble';
import {
  maskUndoCoverageTile, maskUndoDocumentHash, maskUndoHistory, maskUndoIntentTape, maskUndoPixelTileHash, readMaskUndoHistory
} from '../../tests/fixtures/maskUndoIntentTape';
import { pixelIntentTape, pixelTapeRect, pixelTapeRgba } from '../../tests/fixtures/pixelIntentTape';
import { brushRgb, TILE_SIZE, type Dab } from '../brush';
import { screenToWorld } from '../camera';
import type { PaintModules, PaintRenderer } from '../composition/contracts';
import { roundBrush } from '../composition/roundBrushEngine';
import { createMemoryStorage } from '../composition/memoryStorage';
import { symmetryFeature } from '../composition/symmetryFeature';
import { createDocument } from '../document';
import { replayPaintIntents } from './replay';
import { createRawProcessor } from '../strokeProcessors';
import { packTile, unpackTile, type TileData } from '../tilePixels';

afterEach(() => vi.unstubAllGlobals());

it.each([1, 2] as const)('presents pixel tape engine %i byte for byte', async (version) => {
  vi.stubGlobal('OffscreenCanvas', class {});
  const replay = await replayPaintIntents(await pixelIntentTape(version), pixelModules(), new OffscreenCanvas(32, 32), {
    presented: pixelTapeRect
  });
  expect(replay.presented).toMatchObject(pixelTapeRect);
  expect([...Buffer.from(replay.presented!.data, 'base64')]).toEqual([...pixelTapeRgba]);
});

it('replays the mask undo tape with frozen tile hashes and history', async () => {
  vi.stubGlobal('OffscreenCanvas', class {});
  const recorded = await maskUndoIntentTape();
  const hint = `If intentional, re-freeze with ${maskUndoRefreeze} and review maskUndoBaseline.ts.`;
  await expect(JSON.stringify(recorded.tape), hint).toMatchFileSnapshot('../../tests/fixtures/maskUndoIntentTape.json');
  expect(recorded.history, hint).toEqual(maskUndoHistory);
  expect(recorded.pixelTileHash, hint).toBe(maskUndoPixelTileHash);
  expect(recorded.documentHash, hint).toBe(maskUndoDocumentHash);

  const document = vi.fn(createDocument);
  const replay = await replayPaintIntents(recorded.tape, { ...maskModules(), document }, new OffscreenCanvas(32, 32));
  expect(replay.documentHash, hint).toBe(maskUndoDocumentHash);
  expect(Object.values(replay.tiles), hint).toEqual([{ '0,0': maskUndoPixelTileHash }, {}]);
  expect(readMaskUndoHistory(document.mock.results[0]!.value), hint).toEqual(maskUndoHistory);
});

/** The pixel fixture's renderer double: one hard yellow dab on the visible tile. */
function pixelModules(): PaintModules {
  const dabs: Dab[] = [];
  return {
    document: createDocument,
    storage: createMemoryStorage(),
    resources: createBrushResources,
    renderer: async (_canvas, _lost, options) => {
      const readTile = async (tile: TileData) =>
        unpackTile(tile instanceof Uint8Array ? tile : await options!.readTile!(tile));
      const readDebugPresented: NonNullable<PaintRenderer['readDebugPresented']> = async (layers, camera, size, dpr, rect) => {
        const { x, y, width, height } = rect ?? pixelTapeRect;
        const layer = layers.filter(item => item.visible).at(-1);
        const tile = layer?.tiles.get('0,0');
        if (!tile) {
          throw new Error('No visible tile reached the renderer double.');
        }
        const rgba = await readTile(tile);
        const data = new Uint8ClampedArray(width * height * 4);
        for (let row = 0; row < height; row++) {
          for (let col = 0; col < width; col++) {
            const point = screenToWorld({ x: (x + col + 0.5) / dpr, y: (y + row + 0.5) / dpr }, camera, size);
            const offset = (Math.floor(point.y) * TILE_SIZE + Math.floor(point.x)) * 4;
            data.set(rgba.subarray(offset, offset + 4), (row * width + col) * 4);
          }
        }
        return { width, height, data };
      };
      const begin = vi.fn<PaintRenderer['begin']>();
      return createRendererDouble({
        begin,
        async paint(marks: Dab[]) { dabs.push(...marks); },
        async finish() {
          const call = begin.mock.lastCall;
          if (!call) {
            throw new Error('The pixel tape never began a stroke.');
          }
          const [layer, brush] = call;
          const key = '0,0';
          const before = layer.tiles.get(key);
          if (!before) {
            throw new Error('The pixel tape has no baseline tile.');
          }
          const rgba = await readTile(before);
          for (const dab of dabs) {
            const offset = (Math.floor(dab.y) * TILE_SIZE + Math.floor(dab.x)) * 4;
            rgba.set([...brushRgb(brush.color).map(channel => channel * 255), 255], offset);
          }
          return [{ layerId: layer.id, key, before, after: packTile(rgba) }];
        },
        readDebugPresented
      });
    },
    edits: [],
    features: [symmetryFeature],
    processors: { none: createRawProcessor },
    engines: { round: roundBrush.engine },
    selectProcessor: () => 'none' as const,
    selectEngine: () => 'round' as const
  };
}

/** Commits the fixture's mask tile for the hide stroke, which undo then removes. */
function maskModules(): PaintModules {
  let layerId = '';
  let before: TileData | undefined;
  return {
    document: createDocument,
    storage: createMemoryStorage(),
    resources: createBrushResources,
    renderer: async () => createRendererDouble({
      begin(layer: Parameters<PaintRenderer['begin']>[0]) {
        layerId = layer.id;
        before = layer.tiles.get('0,0');
      },
      async finish() {
        if (!layerId) {
          return [];
        }
        return [{ layerId, key: '0,0', before, after: maskUndoCoverageTile() }];
      }
    }),
    edits: [],
    features: [symmetryFeature],
    processors: { none: createRawProcessor },
    engines: { round: roundBrush.engine },
    selectProcessor: () => 'none' as const,
    selectEngine: () => 'round' as const
  };
}
