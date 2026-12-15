import { describe, expect, it } from 'vitest';
import {
  axisQuaternion,
  createAxisDrag,
  createAxisScale,
  createPlaneDrag,
  createRingDrag,
  createTrackballDrag,
  createUniformScale,
  createViewRingDrag,
  intersectPlane,
  multiplyQuaternion,
  rotateVector,
  type Point,
  type Ray
} from './createGizmoDrag';

const rayAt = (p: Point): Ray => ({ origin: [p.x, p.y, 10], direction: [0, 0, -1] });
const project = (p: readonly number[]) => ({ x: p[0]!, y: p[1]! });

describe('frozen transform drags', () => {
  it('projects onto an oblique axis and ignores perpendicular movement', () => {
    const origin: [number, number, number] = [2, 3, 4];
    const axis: [number, number, number] = [1, 0, 0];
    const move = createAxisDrag(origin, axis, { x: 3, y: 4 }, { x: 10, y: 20 })!;
    origin[0] = 100;
    axis[0] = 0;
    expect(move({ x: 12, y: 31 })).toEqual([4, 3, 4]);
    expect(move({ x: 10, y: 20 })).toEqual([2, 3, 4]);
  });

  it('rejects an axis pointing at the camera', () => {
    expect(createAxisDrag([0, 0, 0], [0, 0, 1], { x: 0, y: 0 }, { x: 0, y: 0 })).toBeUndefined();
  });

  it('keeps a plane grab offset and never accumulates moving-origin drift', () => {
    const origin: [number, number, number] = [4, 5, 2];
    const move = createPlaneDrag(origin, [0, 0, 1], { x: 6, y: 8 }, rayAt)!;
    origin[2] = 100;
    expect(move({ x: 9, y: 10 })).toEqual([7, 7, 2]);
    expect(move({ x: 9, y: 10 })).toEqual([7, 7, 2]);
  });

  it('rejects parallel, zero and backward rays', () => {
    for (const direction of [
      [1, 0, 0],
      [0, 0, 0],
      [0, 0, 1]
    ] as const) {
      expect(intersectPlane({ origin: [0, 0, 10], direction }, [0, 0, 0], [0, 0, 1])).toBeUndefined();
    }
    expect(createPlaneDrag([0, 0, 0], [1, 0, 0], { x: 0, y: 0 }, rayAt)).toBeUndefined();
  });

  it('unwraps rotation across pi, survives the center dead zone and permits multiple turns', () => {
    const point = (angle: number) => ({ x: 30 * Math.cos(angle), y: 30 * Math.sin(angle) });
    const rotate = createRingDrag({
      origin: [0, 0, 0],
      a: [1, 0, 0],
      b: [0, 1, 0],
      radius: 30,
      pointer: point(3),
      ringAngle: 3,
      rayAt,
      project
    });
    expect(rotate(point(3.3))).toBeCloseTo(0.3);
    expect(rotate({ x: 0, y: 0 })).toBeCloseTo(0.3);
    expect(rotate(point(3.6))).toBeCloseTo(0.6);
    for (let angle = 4; angle <= 16; angle += 0.5) {
      expect(rotate(point(angle))).toBeCloseTo(angle - 3);
    }
  });

  it('uses a stable tangent for an edge-on ring', () => {
    const rotate = createRingDrag({
      origin: [0, 0, 0],
      a: [1, 0, 0],
      b: [0, 0, 1],
      radius: 30,
      pointer: { x: 0, y: 0 },
      ringAngle: Math.PI / 2,
      rayAt,
      project
    });
    expect(rotate({ x: -30, y: 100 })).toBeCloseTo(1, 3);
  });
});

describe('scale, screen rotation and arcball', () => {
  it('uses the frozen signed projected-distance ratio and ignores perpendicular motion', () => {
    const center = { x: 10, y: 20 },
      axis = { x: 3, y: 4 };
    const resize = createAxisScale(center, axis, { x: 40, y: 60 })!;
    center.x = 100;
    axis.x = 0;
    expect(resize({ x: 54, y: 98 })).toBeCloseTo(1.776);
    expect(resize({ x: 80, y: 70 })).toBeCloseTo(1.64);
    expect(resize({ x: -20, y: -20 })).toBe(0.05);
    expect(createAxisScale({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 40, y: 0 })).toBeUndefined();
    expect(createAxisScale({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 40 })).toBeUndefined();
  });
  it('uniform scaling starts at one at the center and stays positive', () => {
    const down = { x: 10, y: 10 };
    const resize = createUniformScale(down);
    down.x = 100;
    expect(resize({ x: 10, y: 10 })).toBe(1);
    expect(resize({ x: 55, y: -35 })).toBe(2);
    expect(resize({ x: -1000, y: 1000 })).toBe(0.05);
  });
  it('unwraps the view ring and ignores the pivot dead zone', () => {
    const p = (a: number) => ({ x: 50 * Math.cos(a), y: 50 * Math.sin(a) });
    const turn = createViewRingDrag({ x: 0, y: 0 }, p(3));
    expect(turn(p(3.4))).toBeCloseTo(0.4);
    expect(turn({ x: 0, y: 0 })).toBeCloseTo(0.4);
    expect(turn(p(4))).toBeCloseTo(1);
  });
  it('maps a quarter sphere to a quarter turn in the frozen camera basis', () => {
    const turn = createTrackballDrag({ x: 0, y: 0 }, 100, { x: 0, y: 0 }, [1, 0, 0], [0, 1, 0], [0, 0, 1]);
    expect(rotateVector(turn({ x: 100, y: 0 }), [0, 0, 1])[0]).toBeCloseTo(1);
    expect(turn({ x: 0, y: 0 })).toEqual([0, 0, 0, 1]);
    expect(Math.hypot(...turn({ x: 10000, y: 10000 }))).toBeCloseTo(1);
    const opposite = createTrackballDrag({ x: 0, y: 0 }, 100, { x: -100, y: 0 }, [1, 0, 0], [0, 1, 0], [0, 0, 1]);
    expect(rotateVector(opposite({ x: 100, y: 0 }), [-1, 0, 0])[0]).toBeCloseTo(1);
  });
  it('composes rotations without dropping orientation or changing vector length', () => {
    const q = multiplyQuaternion(axisQuaternion([0, 1, 0], Math.PI / 2), axisQuaternion([1, 0, 0], Math.PI / 2));
    expect(rotateVector(q, [0, 1, 0])[0]).toBeCloseTo(1);
    expect(Math.hypot(...q)).toBeCloseTo(1);
  });
});
