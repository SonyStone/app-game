import { openPsd } from '@app-game/psd/viewer';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultCamera } from './camera';
import { createDocument, type Layer } from './document';
import { composeStack, quantized, tileSources } from './layerStack';
import { shownLayers } from './layerTree';
import { readPaintFile, writePaintFile } from './paintFile';
import { readPsdFile, writePsdFile } from './psdFile';
import { snapshotDocument } from './storage';
import { TILE_BYTES, type TileData } from './tilePixels';

/** Sample documents of the PSD package, some made by Photoshop; see its `test/examples/NOTICE`. */
const samples = Object.fromEntries(
  ['examples', 'editor'].flatMap((directory) => {
    const url = new URL(`../../psd/test/${directory}/`, import.meta.url);
    const files = readdirSync(url).filter((name) => name.endsWith('.psd'));
    return files.map((name) => [name, new Uint8Array(readFileSync(new URL(name, url)))] as const);
  })
);
const read = async (data: TileData) => data as Uint8Array;
const view = { width: 100, height: 100 };
const open = (name: string) => readPsdFile(new Blob([samples[name] as Uint8Array<ArrayBuffer>]), view);
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
type Drawing = Awaited<ReturnType<typeof readPsdFile>>;

describe('Photoshop documents as drawings', () => {
  it.each(Object.keys(samples))('%s keeps its look in Photoshop through an untouched save', async (name) => {
    const drawing = await open(name);
    const saved = await bytesOf(
      await writePsdFile(drawing.nodes, read, undefined, false, undefined, { source: drawing.psdSource })
    );
    const reopened = await readPsdFile(new Blob([saved]), view);
    const facts = (nodes: ReturnType<typeof outline>) =>
      drawing.psdSource ? nodes : nodes.map((node) => ({ ...node, psd: undefined }));
    expect(facts(outline(reopened))).toEqual(facts(outline(drawing)));
    if (drawing.psdSource && !name.includes('16')) {
      // Translucent colors are stored premultiplied, which can move them by a level.
      expect(farthest(await rendered(saved), await rendered(samples[name]!))).toBeLessThanOrEqual(2);
    }
  });

  it.each([
    'pass-through-groups.psd',
    'groups.psd',
    'masks.psd',
    'adjustment-stack.psd',
    'flat-rgb8.psd',
    'layer-comps.psd'
  ])('%s shows on the canvas as Photoshop shows it', async (name) => {
    const drawing = await open(name);
    const { width, height } = drawing.psdSource!;
    const expected = await rendered(samples[name]!);
    const layers = shownLayers(drawing.nodes);
    let beyond = 0;
    for (let ty = 0; ty * 256 < height; ty++) {
      for (let tx = 0; tx * 256 < width; tx++) {
        const { read: pixels, readMask } = tileSources(`${tx},${ty}`, read);
        const tile = quantized(await composeStack(layers, TILE_BYTES / 4, pixels, false, undefined, readMask));
        for (let y = 0; y < Math.min(256, height - ty * 256); y++) {
          for (let x = 0; x < Math.min(256, width - tx * 256); x++) {
            const at = ((ty * 256 + y) * width + tx * 256 + x) * 4;
            const alpha = expected[at + 3]!;
            for (let channel = 0; channel < 4; channel++) {
              const value = channel === 3 ? alpha : (expected[at + channel]! * alpha) / 255;
              beyond += Number(Math.abs(tile[(y * 256 + x) * 4 + channel]! - value) > 3);
            }
          }
        }
      }
    }

    expect(beyond / (width * height * 4)).toBeLessThan(0.01);
  });

  it('keeps the Photoshop document inside a Paint file', async () => {
    const drawing = await open('type-with-layer-styles.psd');
    const saved = snapshotDocument(
      drawing.nodes,
      drawing.activeId,
      defaultCamera(),
      {},
      false,
      undefined,
      false,
      drawing.psdSource
    );
    const reopened = await readPaintFile(await writePaintFile(saved, read));
    expect(saved.version).toBe(7);
    expect(reopened.psdSource).toEqual(drawing.psdSource);
    expect(outline(reopened)).toEqual(outline(drawing));

    const adjusted = await open('adjustment-stack.psd');
    const file = await writePaintFile(snapshotDocument(adjusted.nodes, adjusted.activeId, defaultCamera()), read);
    const tables = (nodes: Drawing['nodes']) => nodes.map((node) => (node as Layer).adjustment);
    expect(tables((await readPaintFile(file)).nodes)).toEqual(tables(adjusted.nodes));
  });

  it('makes text ordinary pixels once it is painted on, until that is undone', async () => {
    const drawing = await open('type-with-layer-styles.psd');
    const doc = createDocument();
    doc.replace(drawing.nodes, drawing.activeId, false, undefined, false, undefined, drawing.psdSource);
    const text = doc.nodes.find((node) => node.psd?.content === 'text') as Layer;
    const [key, before] = [...text.tiles][0]!;
    doc.commit([{ layerId: text.id, key, before, after: new Uint8Array(TILE_BYTES).fill(255) }]);
    expect(doc.node(text.id)!.psd).toEqual({ ...text.psd, content: undefined });

    const contents = async () => {
      const file = await writePsdFile(doc.nodes, read, undefined, false, undefined, { source: doc.psdSource });
      return (await readPsdFile(file, view)).nodes.map(({ psd }) => [psd?.content, psd?.effects]);
    };
    const origin = drawing.nodes.map(({ psd }) => [psd?.content, psd?.effects]);
    const index = drawing.nodes.findIndex(({ id }) => id === text.id);
    expect(await contents()).toEqual(origin.map((entry, at) => (at === index ? [undefined, entry[1]] : entry)));
    doc.undo();
    expect(await contents()).toEqual(origin);
  });

  it('does not paint on an adjustment, but on its mask', async () => {
    const drawing = await open('adjustment-stack.psd');
    const doc = createDocument();
    doc.replace(drawing.nodes, drawing.activeId, false);
    const { id } = doc.nodes.find((node) => node.psd?.content === 'adjustment')!;
    doc.changeLayer({ type: 'delete-mask', id });
    doc.changeLayer({ type: 'select', id });
    expect([doc.activeTarget.type, doc.activeLayer, doc.state().activePaintable]).toEqual(['none', undefined, false]);
    doc.changeLayer({ type: 'add-mask', id });
    expect([doc.activeTarget.type, doc.state().activePaintable]).toEqual(['mask', true]);
    // The state names it an adjustment without sending its table.
    expect(doc.state().nodes.find((node) => node.id === id)).toMatchObject({ isAdjustment: true });
  });
});

/** What identifies the nodes of a drawing, whatever their IDs. */
function outline({ nodes }: { nodes: Drawing['nodes'] }) {
  return nodes.map(({ id: _id, parentId, mask, ...node }) => ({
    ...node,
    ...('tiles' in node ? { tiles: [...node.tiles.keys()] } : {}),
    psd: node.psd && { ...node.psd, record: undefined },
    parent: nodes.findIndex((other) => other.id === parentId),
    mask: mask && { ...mask, id: undefined }
  }));
}

/** The document's layers as Photoshop composites them, straight RGBA. */
async function rendered(bytes: Uint8Array): Promise<Uint8Array> {
  const opened = await openPsd(bytes);
  if (!opened.ok) {
    throw new Error(opened.error.message);
  }

  const { width, height } = opened.value.info;
  const result = opened.value.renderRegion(
    { left: 0, top: 0, width, height },
    {
      linearBlending: false,
      approximate: true,
      textGamma: 1.45,
      vectorPaths: false,
      typeLayers: false,
      smartObjects: null
    }
  );
  if (!result.ok) {
    throw new Error(result.error.message);
  }

  const pixels = result.value.pixels.slice();
  opened.value.close();
  return pixels;
}

/** The largest difference of two straight images, colors weighted by their alpha. */
function farthest(a: Uint8Array, b: Uint8Array) {
  let most = 0;
  for (let index = 0; index < a.length; index++) {
    const weight = index % 4 === 3 ? 1 : a[index - (index % 4) + 3]! / 255;
    most = Math.max(most, Math.abs(a[index]! - b[index]!) * weight);
  }

  return most;
}
