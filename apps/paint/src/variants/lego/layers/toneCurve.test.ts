import { adjustmentTable, maxCurvePoints, straightCurve } from '@app-game/paint-core/adjustments';
import { expect, it } from 'vitest';
import { addTonePoint, moveTonePoint, removeTonePoint, toneLevels, type TonePoints } from './toneCurve';

it.each<TonePoints[]>([
  [
    [
      [0, 0],
      [255, 255]
    ]
  ],
  [
    [
      [20, 40],
      [230, 200]
    ]
  ],
  [
    [
      [0, 0],
      [64, 30],
      [190, 220],
      [255, 255]
    ]
  ],
  [
    [
      [0, 255],
      [100, 90],
      [140, 200],
      [255, 0]
    ]
  ]
])('draws the curve the canvas uses: %j', async (points) => {
  const { ramp } = await adjustmentTable({
    kind: 'curves',
    curves: [points, straightCurve(), straightCurve(), straightCurve()]
  });
  toneLevels(points).forEach((level, input) =>
    expect(Math.abs(level - ramp[input * 4]!), `input ${input}`).toBeLessThanOrEqual(1)
  );
});

it('adds, moves and removes points without letting them pass each other', () => {
  const added = addTonePoint(straightCurve(), [100.4, 300])!;
  expect(added).toEqual({
    points: [
      [0, 0],
      [100, 255],
      [255, 255]
    ],
    index: 1
  });
  expect(addTonePoint(added.points, [102, 0])).toBeUndefined();
  expect(moveTonePoint(added.points, 1, [400, 10])[1]).toEqual([251, 10]);
  expect(moveTonePoint(added.points, 0, [200, 10])[0]).toEqual([96, 10]);
  expect(removeTonePoint(added.points, 1)).toEqual(straightCurve());
  expect(removeTonePoint(added.points, 0)).toEqual(added.points);

  let points: TonePoints = straightCurve();
  for (let input = 10; input < 250; input += 10) {
    points = addTonePoint(points, [input, input])?.points ?? points;
  }

  expect(points).toHaveLength(maxCurvePoints);
});
