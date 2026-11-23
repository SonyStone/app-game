import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createEdgeLoops } from './curvenet-builder';
import { buildDragon, readBonePose, type AnimationJson, type RigJson } from './dragon';
import { anatomicalCurves, curvenetOf } from './dragon-curves';
import { poseShapedDragon } from './dragon-deformer';
import { animationFrame, applyControls, linearBlendSkin, restDragonPose, skinTransforms } from './dragon-rig';
import { read, vertexNeighbours } from './mesh-build';
import { bindProfileMover } from './profile-mover';
import { add, length, sub, type Vec3 } from './vec3';

const assets = new URL('../../../../packages/ogl-examples/skinning/', import.meta.url);
const rig = JSON.parse(readFileSync(new URL('snout-rig.json', assets), 'utf8')) as RigJson;
const animation = JSON.parse(readFileSync(new URL('snout-anim.json', assets), 'utf8')) as AnimationJson;
const dragon = buildDragon(rig);
const loops = createEdgeLoops(dragon.body);
const curves = anatomicalCurves(dragon, loops);
const { net, knots } = curvenetOf(dragon, curves);
const mover = bindProfileMover(net);
const restKnots = net.knotVertices.map((v) => read(dragon.body.positions, v));

describe('dragon curves', () => {
  it('lays the starting curves along mesh edges', () => {
    const neighbours = vertexNeighbours(dragon.body).map((list) => new Set(list));
    expect(curves.length).toBeGreaterThanOrEqual(6);

    for (const curve of curves) {
      const vs = curve.closed ? [...curve.vertices, curve.vertices[0]!] : curve.vertices;
      vs.slice(1).forEach((v, i) => expect(neighbours[vs[i]!]!.has(v)).toBe(true));
    }
  });

  it('reproduces the rest body when no knot moves', () => {
    const { positions } = mover.deform(restKnots);
    expect(maxDistance(positions, dragon.body.positions)).toBeLessThan(1e-9);
  });

  it('changes the body only near a pulled curve', () => {
    const belly = knots.findIndex((k) => k.belly);
    const pulled = restKnots.map((p, k): Vec3 => (k === belly ? add(p, [0, 0, 0.2]) : p));
    const { positions } = mover.deform(pulled);
    const moved = (v: number) => length(sub(read(positions, v), read(dragon.body.positions, v)));
    const knot = net.knotVertices[belly]!;
    const tailTip = maxBy(dragon.body.positions, (p) => -p[2]);

    expect(moved(knot)).toBeGreaterThan(0.15);
    expect(moved(tailTip)).toBeLessThan(1e-9);
  });

  it('poses the unchanged shape like skinning, with no holes or spikes', () => {
    const world = applyControls(dragon, animationFrame(animation.frames.map(readBonePose), 4.5), restDragonPose);
    const transforms = skinTransforms(world, dragon.bindPose);
    const posed = poseShapedDragon(dragon, mover.deform(restKnots).positions, transforms, []);
    expect(posed.every(Number.isFinite)).toBe(true);
    expect(maxDistance(posed, linearBlendSkin(dragon.skin, transforms, dragon.welded))).toBeLessThan(0.3);
  });

  it('turns a stroke into an edge path from its start to its end', () => {
    const a = read(dragon.body.positions, curves[0]!.vertices[0]!);
    const b = read(dragon.body.positions, curves[0]!.vertices[6]!);
    const path = loops.pathAlong([a, b], () => true);
    const neighbours = vertexNeighbours(dragon.body).map((list) => new Set(list));
    expect(path.length).toBeGreaterThan(1);
    path.slice(1).forEach((v, i) => expect(neighbours[path[i]!]!.has(v)).toBe(true));
  });
});

function maxDistance(a: Float64Array, b: Float64Array) {
  let max = 0;

  for (let i = 0; i < a.length; i += 3) {
    max = Math.max(max, Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!, a[i + 2]! - b[i + 2]!));
  }

  return max;
}

function maxBy(positions: Float64Array, score: (p: Vec3) => number) {
  let best = 0;

  for (let v = 1; v < positions.length / 3; v++) {
    if (score(read(positions, v)) > score(read(positions, best))) {
      best = v;
    }
  }

  return best;
}
