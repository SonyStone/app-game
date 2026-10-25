import { describe, expect, it } from 'vitest';
import { cameraFrame, createInitialCamera, project } from './camera';
import { beginMove, beginStretch, cloudFrame, createCloud, pickCloud, settleStretch, tightCorners } from './cloud';
import { CELL_VOXELS, shapeFromStroke, VOXEL_METERS } from './cloudShape';
import { invertMat3, mulMat3, type Mat3, type Vec3 } from './vec3';

const frame = cameraFrame(createInitialCamera(), 1280, 720);

function sideCloud(id = 1) {
  const points = Array.from(
    { length: 20 },
    (_, i): Vec3 => [i * 50 - 500, 1500 + Math.sin((i / 19) * Math.PI) * 200, 0]
  );
  const { shape, origin } = shapeFromStroke(points, 'wall', frame.right, 150, id);
  return createCloud(id, shape, origin, frame.right, 0);
}

describe('invertMat3', () => {
  it('inverts a general matrix', () => {
    const m: Mat3 = [2, 0.5, 0, 0.1, 3, 0.2, 0, 0.4, 1.5];
    const identity = mulMat3(m, invertMat3(m));
    identity.forEach((value, i) => expect(value).toBeCloseTo([1, 0, 0, 0, 1, 0, 0, 0, 1][i]));
  });
});

describe('cloud frame editing', () => {
  it('reports the frame size in meters along the screen axes', () => {
    const cloud = sideCloud();
    const rect = cloudFrame(cloud, frame)!;
    const { tightMax } = cloud.shape;
    expect(rect.metersWide).toBeCloseTo(tightMax[0] * 2, 0);
    expect(rect.metersHigh).toBeGreaterThan(tightMax[1] * 2);
  });

  it('stretches toward the dragged side and keeps the opposite side in place', () => {
    const cloud = sideCloud();
    const before = cloudFrame(cloud, frame)!;
    const stretch = beginStretch(cloud, frame, { x: 1, y: 0 });
    stretch(before.width, 0, false);
    const after = cloudFrame(cloud, frame)!;
    expect(after.width / before.width).toBeCloseTo(2, 1);
    expect(after.metersWide / before.metersWide).toBeCloseTo(2, 1);
    expect(after.metersHigh).toBeCloseTo(before.metersHigh, 0);
    expect(Math.abs(after.left - before.left)).toBeLessThan(2);
  });

  it('keeps the aspect ratio on request', () => {
    const cloud = sideCloud();
    const before = cloudFrame(cloud, frame)!;
    beginStretch(cloud, frame, { x: -1, y: -1 })(-before.width / 2, 0, true);
    const after = cloudFrame(cloud, frame)!;
    expect(after.metersWide / before.metersWide).toBeCloseTo(after.metersHigh / before.metersHigh, 1);
  });

  it('folds a stretch into the shape without changing how the cloud looks', () => {
    const cloud = sideCloud();
    const before = cloudFrame(cloud, frame)!;
    beginStretch(cloud, frame, { x: 1, y: -1 })(before.width * 0.8, -before.height * 0.5, false);
    const stretched = cloudFrame(cloud, frame)!;
    expect(settleStretch(cloud)).toBe(true);
    expect(cloud.basis).toEqual(cloud.rotation);
    const settled = cloudFrame(cloud, frame)!;
    expect(settled.metersWide).toBeCloseTo(stretched.metersWide, 0);
    expect(settled.metersHigh).toBeCloseTo(stretched.metersHigh, 0);
    for (const half of cloud.shape.halfExtent) {
      const cells = (half * 2) / (VOXEL_METERS * CELL_VOXELS);
      expect(cells).toBeCloseTo(Math.round(cells), 6);
    }

    const center = project(frame, cloud.center);
    expect(pickCloud([cloud], frame, center.x, center.y + 20)?.id).toBe(1);
    expect(settleStretch(cloud)).toBe(false);
  });

  it('moves in the screen plane', () => {
    const cloud = sideCloud();
    const start = project(frame, cloud.center);
    beginMove(cloud, frame)(100, -50);
    const end = project(frame, cloud.center);
    expect(end.x - start.x).toBeCloseTo(100, 0);
    expect(end.y - start.y).toBeCloseTo(-50, 0);
  });

  it('never moves the base under the ground', () => {
    const cloud = sideCloud();
    beginMove(cloud, frame)(0, 100000);
    expect(Math.min(...tightCorners(cloud).map((corner) => corner[1]))).toBeGreaterThanOrEqual(49);
  });
});

describe('pickCloud', () => {
  it('finds the cloud under its center and nothing in the empty sky', () => {
    const cloud = sideCloud();
    const center = project(frame, cloud.center);
    expect(pickCloud([cloud], frame, center.x, center.y + 20)?.id).toBe(1);
    expect(pickCloud([cloud], frame, 10, 10)).toBeUndefined();
  });
});
