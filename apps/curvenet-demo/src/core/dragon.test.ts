import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildDragon, readBonePose, type AnimationJson, type RigJson } from './dragon';
import { assembleCurvenetDragon, pinnedPose, rigKnots } from './dragon-deformer';
import { animationFrame, applyControls, linearBlendSkin, restDragonPose, skinTransforms } from './dragon-rig';
import { bindProfileMover } from './profile-mover';

const assets = new URL('../../../../packages/ogl-examples/skinning/', import.meta.url);
const rig = JSON.parse(readFileSync(new URL('snout-rig.json', assets), 'utf8')) as RigJson;
const animation = JSON.parse(readFileSync(new URL('snout-anim.json', assets), 'utf8')) as AnimationJson;
const dragon = buildDragon(rig);
const mover = bindProfileMover(dragon.body);
const frames = animation.frames.map(readBonePose);

function curvenetAt(world: ReturnType<typeof animationFrame>) {
  const transforms = skinTransforms(world, dragon.bindPose);
  const knots = rigKnots(dragon, transforms, restDragonPose);
  const body = mover.deform(knots, { twoSided: true }, pinnedPose(dragon, transforms)).positions;
  return { transforms, positions: assembleCurvenetDragon(dragon, body, transforms, []) };
}

describe('dragon', () => {
  it('reproduces the model in its bind pose', () => {
    const { positions } = curvenetAt(dragon.bindPose);
    expect(maxDistance(positions, dragon.welded)).toBeLessThan(1e-9);
  });

  it('stays close to skinning in an animated pose, with no holes or spikes', () => {
    const world = applyControls(dragon, animationFrame(frames, 4.5), restDragonPose);
    const { transforms, positions } = curvenetAt(world);
    const skinned = linearBlendSkin(dragon.skin, transforms, dragon.welded);
    expect(positions.every(Number.isFinite)).toBe(true);
    expect(maxDistance(positions, skinned)).toBeLessThan(0.3);
  });
});

function maxDistance(a: Float64Array, b: Float64Array) {
  let max = 0;

  for (let i = 0; i < a.length; i += 3) {
    max = Math.max(max, Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!, a[i + 2]! - b[i + 2]!));
  }

  return max;
}
