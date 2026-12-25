import { describe, expect, it, vi } from 'vitest';
import type { DocumentNode, Layer, LayerGroup } from './document';
import { createEffectCoverage } from './effectCoverage';
import type { LayerEffect } from './layerEffects';
import { maskCoverage, newMask, packMaskTile } from './layerMask';
import { packTile, TILE_BYTES } from './tilePixels';

const shadow: LayerEffect = {
  kind: 'dropShadow',
  blend: 'multiply',
  opacity: 0.5,
  color: [0, 0, 0],
  angle: 90,
  globalLight: false,
  distance: 20,
  spread: 0,
  size: 10,
  noise: 0,
  smoothContour: false,
  knockedOut: true
};
const overlay: LayerEffect = { kind: 'colorOverlay', blend: 'normal', opacity: 1, color: [255, 0, 0] };

describe('effect coverage', () => {
  it('reaches into the tiles beside the shape and follows only the tiles that change', async () => {
    const layer = styled('a', { '0,0': filled(), '9,9': filled() });
    const effects = createEffectCoverage(async (data) => data as Uint8Array);
    const first = await effects.update([layer], false);

    const [mask] = first.coverage.get('a')!;
    expect(first.done).toBe(true);
    // The light is above: the shadow falls into the tiles below, and its blur to the sides.
    expect([...mask!.tiles.keys()].sort()).toEqual(
      ['-1,0', '-1,1', '0,0', '0,1', '1,0', '1,1', '10,10', '10,9', '8,10', '8,9', '9,10', '9,9'].sort()
    );
    const below = maskCoverage(mask!.tiles.get('0,1'), 0);
    expect(below[10 * 256 + 128]).toBe(255);
    expect(below[40 * 256 + 128]).toBe(0);

    expect(await effects.update([layer], false)).toMatchObject({ changes: [], done: true, coverage: first.coverage });

    layer.tiles.delete('9,9');
    const second = await effects.update([layer], false);
    expect(second.coverage).toBe(first.coverage);
    expect(second.changes.map(({ key }) => key).sort()).toEqual(['10,10', '10,9', '8,10', '8,9', '9,10', '9,9'].sort());
    expect(mask!.tiles.size).toBe(6);
  });

  it('knows a stored tile by its version, and leaves the colors of effects out', async () => {
    const read = vi.fn(async () => filled());
    const effects = createEffectCoverage(read);
    const layer = styled('a', {});
    layer.tiles.set('0,0', { storageId: 'one', byteLength: 8 });
    await effects.update([layer], false);
    const reads = read.mock.calls.length;

    layer.tiles.set('0,0', { storageId: 'one', byteLength: 8 });
    const recolored = { ...layer, effects: [{ ...shadow, color: [9, 9, 9] as [number, number, number], opacity: 1 }] };
    expect((await effects.update([recolored], false)).changes).toEqual([]);
    expect(read).toHaveBeenCalledTimes(reads);

    const wider = { ...layer, effects: [{ ...shadow, size: 40 }] };
    expect((await effects.update([wider], false)).changes.length).toBeGreaterThan(0);
  });

  it('goes on where a pause stopped it', async () => {
    const tiles = Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`${index * 4},0`, filled()]));
    const layer = styled('a', tiles);
    const whole = await createEffectCoverage(async (data) => data as Uint8Array).update([layer], false);

    const effects = createEffectCoverage(async (data) => data as Uint8Array);
    let rounds = 0;
    let result = await effects.update([layer], false, { pause: () => true });
    while (!result.done && rounds < 100) {
      rounds++;
      result = await effects.update([layer], false, { pause: () => true });
    }

    expect(rounds).toBeGreaterThan(2);
    const bytes = ({ coverage }: typeof whole) =>
      [...coverage.get('a')![0]!.tiles].sort().map(([key, tile]) => [key, Buffer.from(tile as Uint8Array)] as const);
    const expected = bytes(whole);
    expect(bytes(result).map(([key]) => key)).toEqual(expected.map(([key]) => key));
    expect(bytes(result).every(([, tile], index) => tile.equals(expected[index]![1]))).toBe(true);
  });

  it('changes the tiles asked for first together, before the others', async () => {
    const tiles = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`${index * 8},0`, filled()]));
    const layer = styled('a', tiles);
    const effects = createEffectCoverage(async (data) => data as Uint8Array);
    const first = (key: string) => Number(key.split(',')[0]) >= 30;
    const options = { pause: () => true, first };
    let result = await effects.update([layer], false, options);
    while (!result.firstDone) {
      expect(result.changes).toEqual([]);
      result = await effects.update([layer], false, options);
    }

    expect(result.done).toBe(false);
    expect(result.changes.filter(({ key }) => first(key)).length).toBeGreaterThan(4);
    expect(result.coverage.get('a')![0]!.tiles.has('0,0')).toBe(false);
  });

  it('takes the shape through the mask, and a Color Overlay as covering everything', async () => {
    const layer = styled('a', { '0,0': filled() });
    layer.mask = { ...newMask('mask'), tiles: new Map([['0,0', packMaskTile(new Uint8Array(65536))]]) };
    layer.effects = [shadow, overlay];
    const { coverage } = await createEffectCoverage(async (data) => data as Uint8Array).update([layer], false);

    const [hidden, everywhere] = coverage.get('a')!;
    expect(hidden!.tiles.size).toBe(0);
    expect(everywhere).toMatchObject({ outside: 255 });
    expect(everywhere!.tiles.size).toBe(0);
  });

  it('follows what is inside a folder, down to its own effects, and forgets effects that go', async () => {
    const inner = { ...styled('inner', { '0,0': filled() }), parentId: 'folder' };
    const folder: LayerGroup = {
      kind: 'group',
      id: 'folder',
      name: '',
      visible: true,
      opacity: 1,
      blend: 'normal',
      effects: [shadow]
    };
    const nodes: DocumentNode[] = [inner, folder];
    const effects = createEffectCoverage(async (data) => data as Uint8Array);
    const { coverage } = await effects.update(nodes, false);
    // The folder's shadow is of the layer and of its shadow.
    const deep = (id: string) => maskCoverage(coverage.get(id)![0]!.tiles.get('0,1'), 0)[35 * 256 + 128]!;
    expect(deep('inner')).toBe(0);
    expect(deep('folder')).toBeGreaterThan(0);

    const hidden = await effects.update([{ ...inner, visible: false }, folder], false);
    expect(hidden.coverage.get('folder')![0]!.tiles.size).toBe(0);

    const plain = await effects.update([{ ...inner, effects: undefined }, folder], false);
    expect([...plain.coverage.keys()]).toEqual(['folder']);
  });
});

function styled(id: string, tiles: Record<string, Uint8Array>): Layer {
  return {
    id,
    name: id,
    visible: true,
    opacity: 1,
    blend: 'normal',
    effects: [shadow],
    tiles: new Map(Object.entries(tiles))
  };
}

function filled() {
  return packTile(new Uint8Array(TILE_BYTES).fill(255));
}
