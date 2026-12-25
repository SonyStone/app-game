import { expect, it } from 'vitest';
import {
  adjustmentSettingsSchema,
  adjustmentTable,
  newAdjustmentSettings,
  type AdjustmentSettings
} from './adjustments';
import { defaultCamera } from './camera';
import { adjustColor } from './colorTable';
import { createDocument, type Layer } from './document';
import { readPaintFile, writePaintFile } from './paintFile';
import { readPsdFile, writePsdFile } from './psdFile';
import { snapshotDocument } from './storage';
import { documentHash } from './tileHash';
import { TILE_BYTES, type TileData } from './tilePixels';

const read = async (data: TileData) => data as Uint8Array;
const darker = newAdjustmentSettings('curves') as Extract<AdjustmentSettings, { kind: 'curves' }>;
darker.curves[0] = [
  [0, 0],
  [128, 64],
  [255, 255]
];
const turned = {
  ...(newAdjustmentSettings('hueSaturation') as Extract<AdjustmentSettings, { kind: 'hueSaturation' }>)
};
turned.master = [120, 0, 0];

it.each(['curves', 'hueSaturation'] as const)('starts %s changing nothing', async (kind) => {
  const settings = newAdjustmentSettings(kind);
  expect(adjustmentSettingsSchema.parse(settings)).toEqual(settings);
  const table = await adjustmentTable(settings);
  const out = [0, 0, 0];
  for (const color of [
    [0, 0, 0],
    [0.2, 0.7, 0.4],
    [1, 0.5, 0],
    [1, 1, 1]
  ]) {
    adjustColor(table, color, out);
    color.forEach((value, channel) => expect(out[channel]).toBeCloseTo(value, 1));
  }
});

it('makes the colors Photoshop would', async () => {
  const out = [0, 0, 0];
  adjustColor(await adjustmentTable(darker), [128 / 255, 0, 1], out);
  expect(out.map((value) => Math.round(value * 255))).toEqual([64, 0, 255]);
  adjustColor(await adjustmentTable(turned), [1, 0, 0], out);
  expect(out.map((value) => Math.round(value * 255))).toEqual([0, 255, 0]);
});

it('refuses a curve that goes back or a hue out of range', () => {
  expect(
    adjustmentSettingsSchema.safeParse({
      ...darker,
      curves: [
        [
          [9, 0],
          [9, 9]
        ],
        ...darker.curves.slice(1)
      ]
    }).success
  ).toBe(false);
  expect(adjustmentSettingsSchema.safeParse({ ...turned, master: [181, 0, 0] }).success).toBe(false);
});

it('adds and changes an adjustment as undo steps, and keeps its settings in Paint and Photoshop files', async () => {
  const doc = createDocument();
  const base = doc.activeId;
  doc.commit([{ layerId: base, key: '0,0', before: undefined, after: new Uint8Array(TILE_BYTES).fill(255) }]);
  doc.addAdjustment(
    { name: 'Curves', settings: darker, table: await adjustmentTable(darker) },
    { parentId: null, anchorId: base, side: 'above' },
    true
  );
  const id = doc.activeId;
  expect(doc.state().nodes.at(-1)).toMatchObject({
    id,
    name: 'Curves',
    isAdjustment: true,
    adjustmentSettings: darker,
    clipping: true
  });
  const hashes = [documentHash({ nodes: doc.nodes, linearBlending: true, activeId: id, maskTarget: false })];
  doc.setAdjustment(id, turned, await adjustmentTable(turned));
  hashes.push(documentHash({ nodes: doc.nodes, linearBlending: true, activeId: id, maskTarget: false }));
  expect(new Set(hashes).size).toBe(2);
  expect(() => doc.setAdjustment(base, darker, { ramp: new Uint8Array(1024) })).toThrow('Only an adjustment');

  const settings = (nodes: typeof doc.nodes) => nodes.map((node) => (node as Layer).adjustmentSettings);
  const paint = await readPaintFile(await writePaintFile(snapshotDocument(doc.nodes, id, defaultCamera()), read));
  expect(settings(paint.nodes)).toEqual([undefined, turned]);
  const psd = await readPsdFile(await writePsdFile(doc.nodes, read), { width: 100, height: 100 });
  expect(settings(psd.nodes)).toEqual([undefined, turned]);
  expect(psd.nodes[1]).toMatchObject({ clipping: true, psd: { content: 'adjustment', label: 'Hue/Saturation' } });

  doc.undo();
  expect(settings(doc.nodes)).toEqual([undefined, darker]);
  doc.undo();
  expect(doc.nodes).toHaveLength(1);
});
