import { DENSITY_MIPS, VOLUME_RESOLUTION } from './bakeShader';

/** Slots per atlas axis; their product is the most clouds the scene holds at once. */
export const ATLAS_SLOTS = [4, 4, 2] as const;

/** How many clouds fit in the atlas. */
export const MAX_CLOUDS = ATLAS_SLOTS[0] * ATLAS_SLOTS[1] * ATLAS_SLOTS[2];

/**
 * One 3D `r8unorm` texture holding every cloud's density volume in its own slot, so the tracer binds
 * a single texture. Slots never share texels: each cloud is sampled half a texel inside its slot.
 * The first mip levels stay inside their slots too and hold each cloud's blurred density.
 */
export function createAtlas(device: GPUDevice) {
  const texture = device.createTexture({
    label: 'cloud atlas',
    dimension: '3d',
    format: 'r8unorm',
    size: ATLAS_SLOTS.map((slots) => slots * VOLUME_RESOLUTION) as [number, number, number],
    mipLevelCount: DENSITY_MIPS + 1,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
  });
  const owners = new Map<number, number>();

  return {
    texture,

    /** The slot holding `owner`'s volume, claiming a free one first; `undefined` when the atlas is full. */
    claim(owner: number) {
      const existing = owners.get(owner);
      if (existing !== undefined) {
        return existing;
      }

      const taken = new Set(owners.values());
      const free = Array.from({ length: MAX_CLOUDS }, (_, slot) => slot).find((slot) => !taken.has(slot));
      if (free !== undefined) {
        owners.set(owner, free);
      }

      return free;
    },

    /** Frees `owner`'s slot for the next cloud. */
    release(owner: number) {
      owners.delete(owner);
    },

    slotOf(owner: number) {
      return owners.get(owner);
    }
  };
}

/** The texel origin of `slot` in an atlas whose slots are `resolution` texels wide. */
export function slotOrigin(slot: number, resolution = VOLUME_RESOLUTION): [number, number, number] {
  const [sx, sy] = ATLAS_SLOTS;
  return [slot % sx, Math.floor(slot / sx) % sy, Math.floor(slot / (sx * sy))].map((index) => index * resolution) as [
    number,
    number,
    number
  ];
}
