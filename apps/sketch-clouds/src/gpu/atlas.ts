import { CELL_VOXELS } from '../scene/cloudShape';

/** Voxels along each axis of the density atlas. */
export const ATLAS_SIZE = [512, 512, 256] as const;

/** Majorant cells along each axis of the density atlas: one per `CELL_VOXELS`³ voxels. */
export const ATLAS_CELLS = ATLAS_SIZE.map((size) => size / CELL_VOXELS) as [number, number, number];

/** Mip levels below the full atlas; level 2 is the blur the view reads for crevices. */
export const DENSITY_MIPS = 3;

/** Light cache slots per axis; their product is the most clouds the scene holds at once. */
export const LIGHT_SLOTS = [4, 4, 2] as const;

/** How many clouds the scene holds at once. */
export const MAX_CLOUDS = LIGHT_SLOTS[0] * LIGHT_SLOTS[1] * LIGHT_SLOTS[2];

/** Where a cloud lives on the GPU: its block of density atlas cells and its light cache slot. */
export type AtlasRegion = {
  /** First majorant cell of the block. */
  cellOrigin: [number, number, number];
  /** Majorant cells per axis; the block is `CELL_VOXELS` times as many voxels. */
  cells: [number, number, number];
  slot: number;
};

/**
 * One 3D `r8unorm` texture holding every cloud's density volume in a block of its own size, so all
 * clouds share one voxel size in meters and the tracers bind a single texture. Blocks are whole
 * majorant cells, which keeps the first mip levels inside their blocks too; they never share texels,
 * since each cloud is sampled half a texel inside its block. Blocks are placed first-fit and freed
 * when a cloud goes away.
 */
export function createAtlas(device: GPUDevice) {
  const texture = device.createTexture({
    label: 'cloud atlas',
    dimension: '3d',
    format: 'r8unorm',
    size: [...ATLAS_SIZE],
    mipLevelCount: DENSITY_MIPS + 1,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
  });
  const [nx, ny, nz] = ATLAS_CELLS;
  const taken = new Uint8Array(nx * ny * nz);
  const regions = new Map<number, AtlasRegion>();

  return {
    texture,

    /**
     * The region holding `owner`'s volume of `cells` majorant cells, claiming one first; an owner
     * whose size changed moves to a new block. `undefined` when no block or slot is free.
     */
    claim(owner: number, cells: [number, number, number]) {
      const existing = regions.get(owner);
      if (existing && existing.cells.every((count, axis) => count === cells[axis])) {
        return existing;
      }

      if (existing) {
        mark(existing, 0);
      }

      const slots = new Set([...regions.values()].map((region) => region.slot));
      const slot = existing?.slot ?? Array.from({ length: MAX_CLOUDS }, (_, i) => i).find((i) => !slots.has(i));
      const cellOrigin = slot === undefined ? undefined : findFree(cells);
      if (slot === undefined || !cellOrigin) {
        regions.delete(owner);
        return undefined;
      }

      const region: AtlasRegion = { cellOrigin, cells, slot };
      mark(region, 1);
      regions.set(owner, region);
      return region;
    },

    /** Frees `owner`'s block and slot for the next cloud. */
    release(owner: number) {
      const region = regions.get(owner);
      if (region) {
        mark(region, 0);
        regions.delete(owner);
      }
    },

    regionOf(owner: number) {
      return regions.get(owner);
    }
  };

  function mark({ cellOrigin: [x0, y0, z0], cells: [cx, cy, cz] }: AtlasRegion, value: number) {
    for (let z = z0; z < z0 + cz; z++) {
      for (let y = y0; y < y0 + cy; y++) {
        taken.fill(value, (z * ny + y) * nx + x0, (z * ny + y) * nx + x0 + cx);
      }
    }
  }

  /** The first corner, in z, y, x order, where a free block of `cells` fits; found with a summed-volume table. */
  function findFree([cx, cy, cz]: [number, number, number]): [number, number, number] | undefined {
    if (cx > nx || cy > ny || cz > nz) {
      return undefined;
    }

    // sum[(z·(ny+1) + y)·(nx+1) + x] counts the taken cells below (x, y, z).
    const sum = new Int32Array((nx + 1) * (ny + 1) * (nz + 1));
    const at = (x: number, y: number, z: number) => (z * (ny + 1) + y) * (nx + 1) + x;
    for (let z = 1; z <= nz; z++) {
      for (let y = 1; y <= ny; y++) {
        for (let x = 1; x <= nx; x++) {
          sum[at(x, y, z)] =
            taken[((z - 1) * ny + y - 1) * nx + x - 1] +
            sum[at(x - 1, y, z)] +
            sum[at(x, y - 1, z)] +
            sum[at(x, y, z - 1)] -
            sum[at(x - 1, y - 1, z)] -
            sum[at(x - 1, y, z - 1)] -
            sum[at(x, y - 1, z - 1)] +
            sum[at(x - 1, y - 1, z - 1)];
        }
      }
    }

    for (let z = 0; z + cz <= nz; z++) {
      for (let y = 0; y + cy <= ny; y++) {
        for (let x = 0; x + cx <= nx; x++) {
          const [x1, y1, z1] = [x + cx, y + cy, z + cz];
          const inside =
            sum[at(x1, y1, z1)] -
            sum[at(x, y1, z1)] -
            sum[at(x1, y, z1)] -
            sum[at(x1, y1, z)] +
            sum[at(x, y, z1)] +
            sum[at(x, y1, z)] +
            sum[at(x1, y, z)] -
            sum[at(x, y, z)];
          if (inside === 0) {
            return [x, y, z];
          }
        }
      }
    }

    return undefined;
  }
}
