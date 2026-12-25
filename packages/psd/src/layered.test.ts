import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  decoratePsdLayers,
  psdAdjustmentTable,
  psdSettingsTable,
  readPsdLayers,
  writePsd,
  type PsdAdjustmentSettings,
  type PsdLayer,
  type PsdLayerDecoration,
  type PsdLayeredDocument,
  type PsdLayerNode
} from './index';
import { openPsd } from './viewer';

const files = ['examples', 'editor'].flatMap((directory) => {
  const url = new URL(`../test/${directory}/`, import.meta.url);
  return readdirSync(url).filter((name) => name.endsWith('.psd')).map((name) => ({ name, bytes: new Uint8Array(readFileSync(new URL(name, url))) }));
});

describe('layered documents', () => {
  it.each(files)('$name renders the same after an untouched save', async ({ bytes }) => {
    const document = await readPsdLayers(bytes);
    const saved = await save(document);
    const again = await readPsdLayers(saved);
    // Without a source, as for CMYK, what the nodes only name is gone.
    const kept = (node: PsdLayerNode) => (document.source ? facts(node) : { ...facts(node), content: undefined, label: undefined, effects: undefined, hidden: undefined });
    expect(again.nodes.map(kept)).toEqual(document.nodes.map(kept));

    if (document.mode === 3 && document.depth === 8) {
      expect(await rendered(saved)).toEqual(await rendered(bytes));
    }
  });

  it('names what painting programs cannot show', async () => {
    const nodes = Object.fromEntries(
      await Promise.all(files.map(async ({ name, bytes }) => [name, (await readPsdLayers(bytes)).nodes] as const))
    );
    expect(nodes['adjustment-stack.psd']!.filter(({ content }) => content === 'adjustment').length).toBeGreaterThan(0);
    expect(nodes['adjustment-stack.psd']!.every(({ content, label }) => (content === 'adjustment') === !!label)).toBe(true);
    expect(nodes['rotated-smart-object.psd']!.some(({ content }) => content === 'smartObject')).toBe(true);
    expect(nodes['type-with-layer-styles.psd']!.some(({ content, effects }) => content === 'text' && effects.length)).toBe(true);
    expect(nodes['pass-through-groups.psd']!.some(({ group, blend }) => group && blend === 'passThrough')).toBe(true);
    expect(nodes['masks.psd']!.some(({ mask }) => mask)).toBe(true);
  });

  it('drops what describes the pixels once they change, and keeps the effects', async () => {
    const document = await readPsdLayers(files.find(({ name }) => name === 'type-with-layer-styles.psd')!.bytes);
    const text = document.nodes.find(({ content, effects }) => content === 'text' && effects.length)!;
    const painted = { ...text, pixels: text.pixels.map((value, index) => (index % 4 === 3 ? 255 : value)) };
    const again = await readPsdLayers(await save({ ...document, nodes: document.nodes.map((node) => (node === text ? painted : node)) }));
    const saved = again.nodes[document.nodes.indexOf(text)]!;
    expect(saved.content).toBe('pixels');
    expect(saved.effects).toEqual(text.effects);
    expect(saved.pixels).toEqual(painted.pixels);
  });

  it('writes folders, masks and blending without a source', async () => {
    const pixels = Uint8Array.from({ length: 16 * 16 * 4 }, (_, index) => (index * 37) & 255);
    const node = (name: string, rest: Partial<PsdLayerNode> = {}): PsdLayerNode => ({
      group: false, open: false, name, visible: true, opacity: 1, fill: 1, blend: 'normal', clipping: false, clipsApart: false,
      alphaFills: false, transparencyLocked: false, left: 0, top: 0, width: 16, height: 16, pixels, content: 'pixels',
      effects: [], hidden: [], ...rest
    });
    const folder = (name: string, rest: Partial<PsdLayerNode>) =>
      node(name, { group: true, left: 0, top: 0, width: 0, height: 0, pixels: new Uint8Array(), ...rest });
    const mask = { left: 3, top: 2, width: 5, height: 4, pixels: new Uint8Array(20).fill(90), outside: 255, enabled: true, linked: false };
    const nodes = [
      node('Paper', { blend: 'colorDodge', opacity: 128 / 255 }),
      node('Inner', { parent: 3, mask, clipsApart: true }),
      node('Clipped', { parent: 3, clipping: true, blend: 'difference', alphaFills: true, fill: 51 / 255 }),
      folder('Folder', { open: true, blend: 'multiply', parent: 4, mask: { ...mask, outside: 0, enabled: false, linked: true } }),
      folder('Outer', { blend: 'passThrough' })
    ];
    const again = await readPsdLayers(await save({ width: 16, height: 16, depth: 8, mode: 3, nodes }));
    expect(again.nodes.map(facts)).toEqual(nodes.map(facts));
  });

  it('spreads a mask with a gray outside over the canvas', async () => {
    const document = await readPsdLayers(files.find(({ name }) => name === 'flat-rgb8.psd')!.bytes);
    const mask = { left: 1, top: 1, width: 1, height: 1, pixels: new Uint8Array([10]), outside: 100, enabled: true, linked: true };
    const again = await readPsdLayers(await save({ ...document, nodes: [{ ...document.nodes[0]!, mask }, ...document.nodes.slice(1)] }));
    const saved = again.nodes[0]!.mask!;
    expect(saved.width * saved.height).toBeGreaterThanOrEqual(document.width * document.height);
    expect(new Set(saved.pixels)).toEqual(new Set([10, 100]));
  });

  it('samples adjustments', async () => {
    const document = await readPsdLayers(files.find(({ name }) => name === 'adjustment-stack.psd')!.bytes);
    for (const node of document.nodes.filter(({ content }) => content === 'adjustment')) {
      const table = await psdAdjustmentTable(document.source!, node.record!);
      expect(table, node.label).toBeDefined();
      expect(table!.ramp).toHaveLength(256 * 4);
      expect(table!.cube).toHaveLength(table!.side ** 3 * 4);
    }
  });
});

describe('adjustment settings', () => {
  const line = (): [number, number][] => [[0, 0], [255, 255]];
  const curves: PsdAdjustmentSettings = { kind: 'curves', curves: [[[0, 10], [128, 160], [255, 240]], line(), line(), [[0, 0], [90, 60], [255, 255]]] };

  it('samples settings as it samples the layer they were read from', async () => {
    const document = await readPsdLayers(files.find(({ name }) => name === 'adjustment-stack.psd')!.bytes);
    const editable = document.nodes.filter(({ settings }) => settings);
    expect(editable.map(({ label }) => label)).toEqual(['Curves', 'Hue/Saturation']);
    for (const { settings, record } of editable) {
      expect(await psdSettingsTable(settings!)).toEqual(await psdAdjustmentTable(document.source!, record!));
    }
  });

  it('writes edited settings over the source and new ones without it', async () => {
    const document = await readPsdLayers(files.find(({ name }) => name === 'adjustment-stack.psd')!.bytes);
    const nodes = document.nodes.map((node) => (node.settings?.kind === 'curves' ? { ...node, settings: curves } : node));
    const again = await readPsdLayers(await save({ ...document, nodes }));
    expect(again.nodes.map(facts)).toEqual(nodes.map(facts));
    const fresh = await readPsdLayers(await save({ ...document, source: undefined, nodes: nodes.map((node) => ({ ...node, record: undefined })) }));
    expect(fresh.nodes.find(({ label }) => label === 'Curves')).toMatchObject({ content: 'adjustment', settings: curves });
  });

  it('refuses settings out of range', async () => {
    await expect(psdSettingsTable({ ...curves, curves: [[[0, 0]], line(), line(), line()] })).rejects.toThrow('curve points');
  });
});

/** Saves `document` as a painting program does: flat records, then `decoratePsdLayers`. */
async function save(document: PsdLayeredDocument): Promise<Uint8Array> {
  const { width, height, nodes, source } = document;
  const layers: PsdLayer[] = [];
  const decorations: PsdLayerDecoration[] = [];
  const empty = { left: 0, top: 0, width: 0, height: 0, pixels: new Uint8Array() };
  const write = (parent: number | undefined) => {
    for (const [index, node] of nodes.entries()) {
      if (node.parent !== parent) {
        continue;
      }

      const { name, opacity, fill, visible, clipping, transparencyLocked, clipsApart, alphaFills, mask, record, settings } = node;
      if (node.group) {
        layers.push({ ...empty, name: '', opacity: 1, visible: true, blend: 'normal', clipping: false, transparencyLocked: false });
        decorations.push({ section: 'folderEnd' });
        write(index);
      }

      const passThrough = node.blend === 'passThrough';
      const blend = passThrough ? 'normal' : (node.blend as PsdLayer['blend']);
      const { left, top, pixels } = node;
      layers.push({ name, opacity, fill, visible, clipping, transparencyLocked, blend, left, top, width: node.width, height: node.height, pixels });
      decorations.push({
        ...(node.group ? { section: node.open ? 'openFolder' : 'closedFolder', passThrough } : {}),
        clipsApart, alphaFills, mask, record, settings
      });
    }
  };
  write(undefined);
  const flat = await writePsd({ width, height, layers }, new Uint8Array(width * height * 4));
  return decoratePsdLayers(flat, decorations, source, true);
}

/** What a save must keep of a node; record numbers and the bounds of empty layers are the file's own. */
function facts({ record: _record, left, top, width, height, ...node }: PsdLayerNode) {
  return { ...node, ...(node.pixels.length ? { left, top, width, height } : {}) };
}

/** The document's layers composited as Photoshop does, approximately where the codec cannot do it exactly. */
async function rendered(bytes: Uint8Array) {
  const opened = await openPsd(bytes);
  if (!opened.ok) {
    throw opened.error;
  }

  const { info } = opened.value;
  const result = opened.value.renderRegion(
    { left: 0, top: 0, width: info.width, height: info.height },
    { linearBlending: false, approximate: true, textGamma: 1.45, vectorPaths: false, typeLayers: false, smartObjects: null }
  );
  if (!result.ok) {
    throw result.error;
  }

  const pixels = result.value.pixels.slice();
  opened.value.close();
  return Buffer.from(pixels).toString('base64');
}
