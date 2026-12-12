import { writePsd, type PsdDocument } from '@app-game/psd';
import { expect, it } from 'vitest';
import { threeLayerContext } from '../tests/fixtures/psdCreation';
import { writeLargePsd } from './writeLargePsd';

const context = await threeLayerContext();

it.each([
  [7, 5], [30001, 2], [2, 30001]
])('matches a single codec write byte for byte at %i × %i', async (width, height) => {
  const document: PsdDocument = {
    width, height,
    layers: ['Base', 'Clipped', 'Hidden'].map((name, i) => ({
      name, left: width - 2, top: height - 1, width: 2, height: 1,
      pixels: new Uint8Array([12, 23, 34, 255, 89, 67, 45, 128]),
      opacity: 0.33333, visible: i !== 2, blend: 'multiply', clipping: i === 1, transparencyLocked: i === 2
    }))
  };
  const composite = new Uint8Array(width * height * 4).fill(255);
  composite[0] = 23;
  for (const alpha of [255, 127]) {
    composite[3] = alpha;
    for (const creation of [undefined, context]) {
      const expected = await writePsd(document, composite, creation);
      const actual = await writeLargePsd(structuredClone(document), composite.slice(), creation);
      expect(Buffer.from(await actual.arrayBuffer()).equals(expected), `alpha=${alpha}, complete=${!!creation}`).toBe(true);
    }
  }
});
