import type { Dab } from '@app-game/abr-paint/input';
import { stampBounds } from '@app-game/abr-paint/gpu/stampBounds';
import { roundStampBounds, roundTileSize } from '@app-game/paint-gpu/paintRound';
import { expect, it } from 'vitest';
import { TILE_SIZE } from '../../brush';

it('keeps the round damage bounds of the ABR copy it replaced', () => {
  expect(roundTileSize).toBe(TILE_SIZE);

  let seed = 7;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  for (let run = 0; run < 500; run++) {
    const dabs: Dab[] = Array.from({ length: 1 + Math.floor(random() * 4) }, () => ({
      x: random() * 900 - 150,
      y: random() * 900 - 150,
      radius: random() * 120,
      flow: 1
    }));
    const tileX = Math.floor(random() * 3);
    const tileY = Math.floor(random() * 3);
    expect(roundStampBounds(dabs, tileX, tileY)).toEqual(stampBounds(dabs, tileX, tileY));
  }
});

it('covers the fringe pixel and drops stamps outside the tile', () => {
  expect(roundStampBounds([{ x: 10.5, y: 20.5, radius: 3 }], 0, 0)).toEqual({ x: 6, y: 16, width: 9, height: 9 });
  expect(roundStampBounds([{ x: 600, y: 600, radius: 3 }], 0, 0)).toBeUndefined();
});
