import { buildCurvenet, type KnotInfo, type RingSpec, type SurfacePoint } from './curvenet-builder';
import { read, reorderCuthillMcKee } from './mesh-build';
import type { CurvenetMesh } from './profile-mover';
import { add, length, scale, sub, type Vec3 } from './vec3';

/** The skinned model format of OGL's skinning example (`snout-rig.json`). */
export type RigJson = {
  position: number[];
  uv: number[];
  skinIndex: number[];
  skinWeight: number[];
  rig: { bones: { name: string; parent: number }[]; bindPose: BonePoseJson };
};

/** Bone transforms concatenated over all bones; OGL's bones have no parents, so these are world transforms. */
export type BonePoseJson = { position: number[]; quaternion: number[]; scale: number[] };

/** The baked animation of the same example (`snout-anim.json`). */
export type AnimationJson = { frames: BonePoseJson[] };

/** Model units are centimetres; the demo works in metres. */
export const MODEL_SCALE = 0.01;

/**
 * Prepares OGL's "Snout" dragon for the Profile Mover.
 *
 * The model is a triangle soup with split vertices along UV seams, so
 * vertices are welded by position first. Its largest connected piece is the
 * body; the rest (eyes, teeth, back spikes, claws) are separate pieces that
 * ride along. On the body:
 *
 * - the head, hands, feet and wings stay with skinning: their vertices are
 *   pinned, and the curvenet solve blends the rest of the body into them;
 * - rings of knots go around the torso, arms, legs and tail, laid out from
 *   the joints of the model's own skeleton, with meridians between them.
 *
 * Every other piece either follows its bones (when they are pinned bones) or
 * is carried rigidly by the patch of body skin it sits on.
 */
export function buildDragon(data: RigJson): Dragon {
  const renderCount = data.position.length / 3;
  const bones = data.rig.bones.map((b) => b.name);
  const boneIndex = new Map(bones.map((name, i) => [name, i]));
  const bindPose = readBonePose(data.rig.bindPose);
  const bone = (name: string) => bindPose.t[boneIndex.get(name)!]!;

  // Weld split vertices.
  const weldOf = new Int32Array(renderCount);
  const keyToWeld = new Map<string, number>();
  const welded: number[] = [];
  const weldedBones: number[] = [];
  const weldedWeights: number[] = [];

  for (let i = 0; i < renderCount; i++) {
    const key = `${Math.round(data.position[i * 3]! * 1000)},${Math.round(data.position[i * 3 + 1]! * 1000)},${Math.round(data.position[i * 3 + 2]! * 1000)}`;
    let w = keyToWeld.get(key);

    if (w === undefined) {
      w = welded.length / 3;
      keyToWeld.set(key, w);
      welded.push(data.position[i * 3]! * MODEL_SCALE, data.position[i * 3 + 1]! * MODEL_SCALE, data.position[i * 3 + 2]! * MODEL_SCALE);

      for (let k = 0; k < 4; k++) {
        weldedBones.push(data.skinIndex[i * 4 + k]!);
        weldedWeights.push(data.skinWeight[i * 4 + k]!);
      }
    }

    weldOf[i] = w;
  }

  const weldedCount = welded.length / 3;
  const triangles: number[] = [];

  for (let i = 0; i < renderCount; i += 3) {
    const [a, b, c] = [weldOf[i]!, weldOf[i + 1]!, weldOf[i + 2]!];

    if (a !== b && b !== c && a !== c) {
      triangles.push(a, b, c);
    }
  }

  const skin: SkinWeights = { bones: Uint8Array.from(weldedBones), weights: Float32Array.from(weldedWeights) };
  const rigidBones = new Set(bones.map((name, i) => (RIGID_BONE.test(name) ? i : -1)).filter((i) => i >= 0));
  const rigidShare = (v: number) => {
    let sum = 0;

    for (let k = 0; k < 4; k++) {
      if (rigidBones.has(skin.bones[v * 4 + k]!)) {
        sum += skin.weights[v * 4 + k]!;
      }
    }

    return sum;
  };

  // Split into connected pieces; the largest is the body.
  const component = connectedComponents(weldedCount, triangles);
  const sizes = new Map<number, number>();
  component.forEach((c) => sizes.set(c, (sizes.get(c) ?? 0) + 1));
  const bodyComponent = [...sizes.entries()].sort((a, b) => b[1] - a[1])[0]![0];

  const bodyWelded: number[] = [];
  const localOf = new Int32Array(weldedCount).fill(-1);

  for (let v = 0; v < weldedCount; v++) {
    if (component[v] === bodyComponent) {
      localOf[v] = bodyWelded.length;
      bodyWelded.push(v);
    }
  }

  const bodyTriangles = [];

  for (let i = 0; i < triangles.length; i += 3) {
    if (localOf[triangles[i]!]! >= 0) {
      bodyTriangles.push(localOf[triangles[i]!]!, localOf[triangles[i + 1]!]!, localOf[triangles[i + 2]!]!);
    }
  }

  const bodyPositions = new Float64Array(bodyWelded.length * 3);
  bodyWelded.forEach((w, i) => bodyPositions.set(welded.slice(w * 3, w * 3 + 3), i * 3));
  const body = reorderCuthillMcKee({ positions: bodyPositions, triangles: Uint32Array.from(bodyTriangles) });
  const bodyToWelded = Int32Array.from(body.order, (local) => bodyWelded[local]!);
  const weldedToBody = new Int32Array(weldedCount).fill(-1);
  bodyToWelded.forEach((w, i) => {
    weldedToBody[w] = i;
  });

  const pinned: number[] = [];

  bodyToWelded.forEach((w, i) => {
    if (rigidShare(w) > 0.98) {
      pinned.push(i);
    }
  });

  const pinnedSet = new Set(pinned);
  const dominantBone = (bodyVertex: number) => {
    const w = bodyToWelded[bodyVertex]!;
    let best = 0;

    for (let k = 1; k < 4; k++) {
      if (skin.weights[w * 4 + k]! > skin.weights[w * 4 + best]!) {
        best = k;
      }
    }

    return bones[skin.bones[w * 4 + best]!]!;
  };
  const onBones = (pattern: RegExp) => (v: number) => !pinnedSet.has(v) && pattern.test(dominantBone(v));
  const tip = (a: Vec3, b: Vec3, stretch: number) => add(b, scale(sub(b, a), stretch));

  const specs: RingSpec[] = [
    // The torso gets two patches of open curves, one over the pale belly and
    // one over the back, rather than rings around the whole body: a ring at
    // any height would cross where the legs, arms or tail join.
    {
      name: 'belly',
      chain: TORSO_AXIS,
      rings: [0.15, 0.37, 0.59, 0.78],
      reference: [0, 0, 1],
      angles: [-50, 0, 50],
      open: true,
      meridians: [0, 2],
      accept: onBones(/^(spine|belly)/),
      softness: (ring, angle) => (angle === 0 ? 0.95 : 0.6) * (ring <= 2 ? 1 : 0.6)
    },
    {
      name: 'back',
      chain: TORSO_AXIS,
      rings: [0.59, 0.78, 0.95],
      reference: [0, 0, 1],
      angles: [150, 180, 210],
      open: true,
      meridians: [0, 2],
      accept: onBones(/^(spine|belly)/),
      softness: () => 0.35
    },
    {
      name: 'tail',
      chain: [bone('tail_1_C_1'), bone('tail_2_C_1'), bone('tail_3_C_1'), tip(bone('tail_2_C_1'), bone('tail_3_C_1'), 0.75)],
      rings: [0.12, 0.36, 0.6, 0.82],
      reference: [0, 1, 0],
      angles: [0, 90, 180, 270],
      accept: onBones(/^(tail|spine_1)/),
      softness: (ring) => 0.3 + 0.15 * ring
    },
    ...(['L', 'R'] as const).flatMap((side): RingSpec[] => [
      {
        name: `leg${side}`,
        chain: [bone(`leg_1_${side}_1`), bone(`leg_2_${side}_1`), bone(`leg_3_${side}_1`)],
        rings: [0.3, 0.72],
        reference: [0, 0, 1],
        angles: [0, 90, 180, 270],
        accept: onBones(/^leg/),
        softness: (ring) => (ring === 0 ? 0.35 : 0.15)
      },
      {
        name: `arm${side}`,
        chain: [bone(`arm_1_${side}_1`), bone(`arm_2_${side}_1`), bone(`arm_3_${side}_1`), bone(`arm_4_${side}_1`)],
        rings: [0.6, 0.86],
        reference: [0, 1, 0],
        angles: [0, 90, 180, 270],
        accept: onBones(/^arm/),
        softness: () => 0.25
      }
    ])
  ];

  const curvenet = buildCurvenet(body, specs, pinnedSet);

  // Pieces other than the body.
  const pieces = new Map<number, number[]>();

  for (let v = 0; v < weldedCount; v++) {
    if (component[v] !== bodyComponent) {
      const list = pieces.get(component[v]!) ?? [];
      list.push(v);
      pieces.set(component[v]!, list);
    }
  }

  const passengers: Passenger[] = [...pieces.values()].map((vertices) => {
    if (vertices.every((v) => rigidShare(v) > 0.98)) {
      return { vertices, anchors: [] };
    }

    const centroid = scale(
      vertices.reduce<Vec3>((sum, v) => add(sum, read(welded, v)), [0, 0, 0]),
      1 / vertices.length
    );
    const anchors = [...Array(body.positions.length / 3).keys()]
      .map((b) => ({ b, d: length(sub(read(body.positions, b), centroid)) }))
      .sort((x, y) => x.d - y.d)
      .slice(0, ANCHOR_COUNT)
      .map((x) => x.b);
    return { vertices, anchors };
  });

  return {
    body: { positions: body.positions, triangles: body.triangles, knotVertices: curvenet.knotVertices, curves: curvenet.curves, pinned },
    knots: curvenet.knots,
    guides: curvenet.guides,
    bodyToWelded,
    welded: Float64Array.from(welded),
    weldedTriangles: Uint32Array.from(triangles),
    skin,
    renderToWelded: weldOf,
    uv: Float32Array.from(data.uv),
    passengers,
    bones,
    bindPose
  };
}

/** The dragon ready for the demo. */
export type Dragon = {
  /** The body piece with its curvenet; vertex order differs from `welded`. */
  body: CurvenetMesh & { pinned: number[] };
  /** One entry per knot of `body.knotVertices`. */
  knots: KnotInfo[];
  /** Each curve as a smooth spline on the rest body surface, in the order of `body.curves`; what gets drawn. */
  guides: SurfacePoint[][];
  /** Welded vertex of each body vertex. */
  bodyToWelded: Int32Array;
  /** Rest positions of all welded vertices, in metres. */
  welded: Float64Array;
  /** Triangles over the welded vertices, all pieces. */
  weldedTriangles: Uint32Array;
  /** Bone influences per welded vertex. */
  skin: SkinWeights;
  /** Welded vertex of each vertex of the original triangle soup, which is what gets drawn. */
  renderToWelded: Int32Array;
  /** UVs of the triangle soup. */
  uv: Float32Array;
  passengers: Passenger[];
  bones: string[];
  bindPose: BonePose;
};

/** Up to four bone influences per vertex. */
export type SkinWeights = { bones: Uint8Array; weights: Float32Array };

/**
 * A piece riding on the body. Without anchors it follows its own bones;
 * with anchors it moves rigidly with those body vertices.
 */
export type Passenger = { vertices: number[]; anchors: number[] };

/** Rotation quaternions [x, y, z, w] and translations of every bone. */
export type BonePose = { q: [number, number, number, number][]; t: Vec3[] };

/** A vertical line through the middle of the upright torso, which its curves are laid out around. */
const TORSO_AXIS: Vec3[] = [
  [0, 0.25, -0.2],
  [0, 1.6, -0.2]
];

/** Bones whose vertices stay with skinning: head and face, hands, feet, wings. */
const RIGID_BONE = /^(head|jaw|tongue|mouth|brow|nostril|eye|finger|arm_4|leg_[345]|heel|wing)/;

/** How many nearby body vertices carry each loose piece. */
const ANCHOR_COUNT = 10;

export function readBonePose(pose: BonePoseJson): BonePose {
  const count = pose.position.length / 3;
  return {
    q: Array.from({ length: count }, (_, i) => [
      pose.quaternion[i * 4]!,
      pose.quaternion[i * 4 + 1]!,
      pose.quaternion[i * 4 + 2]!,
      pose.quaternion[i * 4 + 3]!
    ]),
    t: Array.from({ length: count }, (_, i): Vec3 => [
      pose.position[i * 3]! * MODEL_SCALE,
      pose.position[i * 3 + 1]! * MODEL_SCALE,
      pose.position[i * 3 + 2]! * MODEL_SCALE
    ])
  };
}

function connectedComponents(count: number, triangles: number[]) {
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }

    return x;
  };

  for (let i = 0; i < triangles.length; i += 3) {
    parent[find(triangles[i]!)] = find(triangles[i + 1]!);
    parent[find(triangles[i + 1]!)] = find(triangles[i + 2]!);
  }

  return Int32Array.from({ length: count }, (_, i) => find(i));
}
