import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildDragon, readBonePose, type AnimationJson, type RigJson } from './dragon';
import { buildDragonCurvenet } from './dragon-curves';
import { assembleDragonFromCurvenet, pinnedExtremityPose } from './dragon-deformer';
import { animationFrame, applyControls, dualQuaternionSkin, linearBlendSkin, restDragonPose, skinTransforms } from './dragon-rig';
import { read, vertexNeighbours } from './mesh-build';
import { bindProfileMover } from './profile-mover';
import { meshVolume } from './rig';
import { add, length, sub, type Vec3 } from './vec3';

const assets = new URL('../../../../packages/ogl-examples/skinning/', import.meta.url);
const rig = JSON.parse(readFileSync(new URL('snout-rig.json', assets), 'utf8')) as RigJson;
const animation = JSON.parse(readFileSync(new URL('snout-anim.json', assets), 'utf8')) as AnimationJson;
const dragon = buildDragon(rig);
const curvenet = buildDragonCurvenet(dragon);
const { net, knots, names } = curvenet;
const mover = bindProfileMover(net);
const restKnots = net.knotVertices.map((v) => read(net.positions, v));
const neighbours = vertexNeighbours(net).map((list) => new Set(list));
const restVolume = meshVolume(dragon.welded, dragon.weldedTriangles);

describe('dragon curvenet', () => {
  it('rings the torso all the way round and includes both front and back centerlines', () => {
    const rings = net.curves.filter((_, c) => names[c]!.startsWith('туловище:') || names[c]!.startsWith('хвост:'));
    expect(rings.length).toBeGreaterThanOrEqual(6);
    rings.forEach((ring) => expect(ring.closed).toBe(true));
    expect(names).toContain('центр: пузо');
    expect(names).toContain('центр: спина');
    expect(names).toContain('меридиан спина L');
    expect(names).toContain('меридиан спина R');
  });

  it('runs every curve along edges of the cut mesh', () => {
    for (const curve of net.curves) {
      const vs = curve.closed ? [...curve.vertices, curve.vertices[0]!] : curve.vertices;
      vs.slice(1).forEach((v, i) => expect(neighbours[vs[i]!]!.has(v)).toBe(true));
    }
  });

  it('puts knots only where curves meet or end', () => {
    const uses = new Map<number, number>();
    net.curves.forEach((c) => c.vertices.forEach((v) => uses.set(v, (uses.get(v) ?? 0) + 1)));
    const ends = new Set(net.curves.filter((c) => !c.closed).flatMap((c) => [c.vertices[0]!, c.vertices[c.vertices.length - 1]!]));
    const lonely = net.knotVertices.filter((v) => (uses.get(v) ?? 0) < 2 && !ends.has(v));
    const padded = net.curves.filter((c) => c.closed && c.vertices.filter((v) => (uses.get(v) ?? 0) > 1).length < 3);
    lonely.forEach((v) => expect(padded.some((c) => c.vertices.includes(v))).toBe(true));
  });

  it('reproduces the rest body when no knot moves', () => {
    const { positions } = mover.deform(restKnots);
    expect(maxDistance(positions, net.positions)).toBeLessThan(1e-9);
  });

  it('changes the body smoothly near a pulled knot without moving distant parts', () => {
    const belly = knots.findIndex((k) => k.belly);
    const pulled = restKnots.map((p, k): Vec3 => (k === belly ? add(p, [0, 0, 0.2]) : p));
    const { positions } = mover.deform(pulled);
    const moved = (v: number) => length(sub(read(positions, v), read(net.positions, v)));
    const tailTip = maxBy(net.positions, (p) => -p[2]);

    expect(moved(net.knotVertices[belly]!)).toBeGreaterThan(0.15);
    expect(moved(tailTip)).toBeLessThan(1e-5);
  });

  it('actually articulates the dragon through Profile Mover in posed frames', () => {
    const frames = animation.frames.map(readBonePose);
    const world = applyControls(dragon, animationFrame(frames, 4.5), { ...restDragonPose, twist: 90, tailCurl: 0.8 });
    const transforms = skinTransforms(world, dragon.bindPose);
    const posedKnots = knots.map((knot) => dualQuaternionSkin(curvenet.skin, knot.vertex, transforms, read(net.positions, knot.vertex)).point);
    const pinnedPose = pinnedExtremityPose(curvenet, transforms);
    const { positions, milliseconds } = mover.deform(posedKnots, { twoSided: true }, pinnedPose);
    const welded = assembleDragonFromCurvenet(dragon, curvenet, positions, transforms, []);
    const lbs = linearBlendSkin(dragon.skin, transforms, dragon.welded);
    const volCurvenet = meshVolume(welded, dragon.weldedTriangles) / restVolume;
    const volLbs = meshVolume(lbs, dragon.weldedTriangles) / restVolume;

    expect(welded.every(Number.isFinite)).toBe(true);
    expect(volCurvenet).toBeGreaterThan(0.9);
    expect(volCurvenet).toBeGreaterThanOrEqual(volLbs - 0.02);
    expect(milliseconds).toBeLessThan(20);
  });

  it('lays a drawn stroke along edges', () => {
    const a = read(net.positions, net.curves[0]!.vertices[0]!);
    const b = read(net.positions, net.curves[0]!.vertices[Math.min(10, net.curves[0]!.vertices.length - 1)]!);
    const drawn = buildDragonCurvenet(dragon, [[add(a, [0, 0.1, 0]), add(b, [0, 0.1, 0])]]);
    const stroke = drawn.net.curves[drawn.net.curves.length - 1]!;
    const near = vertexNeighbours(drawn.net).map((list) => new Set(list));
    expect(drawn.names[drawn.names.length - 1]).toBe('нарисованная');
    stroke.vertices.slice(1).forEach((v, i) => expect(near[stroke.vertices[i]!]!.has(v)).toBe(true));
  });
});

function maxDistance(a: Float64Array, b: Float64Array) {
  let max = 0;

  for (let i = 0; i < Math.min(a.length, b.length); i += 3) {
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
