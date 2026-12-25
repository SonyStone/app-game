import { expect, it } from 'vitest';
import { effectNames, layerEffectSchema, newEffect, newEffectKinds, orderEffects, placeStroke } from './layerEffects';

it('makes new effects that the schema takes and that stand out from the brush color', () => {
  for (const color of [
    [20, 30, 40],
    [250, 240, 200]
  ] as [number, number, number][]) {
    for (const kind of newEffectKinds) {
      const effect = newEffect(kind, color);
      expect(layerEffectSchema.parse(effect), effectNames[kind]).toEqual(effect);
      expect(effect.color).toEqual(kind === 'outerGlow' ? color : expect.not.arrayContaining(color));
    }
  }
});

it('orders effects as Photoshop paints them and keeps the order within a kind', () => {
  const stroke = newEffect('stroke', [0, 0, 0]);
  if (stroke.kind !== 'stroke') {
    throw new Error('Not a stroke.');
  }

  const inside = placeStroke(stroke, 'inside');
  const [first, second] = [newEffect('dropShadow', [0, 0, 0]), newEffect('dropShadow', [0, 0, 0])];
  const overlay = newEffect('colorOverlay', [0, 0, 0]);
  const ordered = orderEffects([inside, first, overlay, stroke, second]);
  expect(ordered.map((effect) => [first, second, stroke, overlay, inside].indexOf(effect))).toEqual([0, 1, 2, 3, 4]);
  expect(placeStroke({ ...stroke, blend: 'overlay' }, 'center')).toMatchObject({ replaces: false });
});
