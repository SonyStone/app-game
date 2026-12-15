import { add, addScaled, determinant, invertMat3, mulMat3, mulMat3Vec, scale, sub, type Mat3, type Vec3 } from './vec3';

/**
 * How a stroke was laid into the world: on the horizontal cloud layer seen from above, or on an
 * upright plane facing the camera, where the line traces the cloud's silhouette.
 */
export type StrokePlane = 'ground' | 'wall';

/**
 * Distance from the outline over the stroke's plane, sampled on a grid of square cells: zero outside
 * the filled area, growing toward its middle. Cell `(i, j)` holds the distance at local plane point
 * `origin + (i, j) · cell`; plane axes are local x and z for a ground cloud, local x and y for a wall.
 * The support asks it where a sphere fits, the bake clips the cloud by its signed twin and times its
 * condensing by it.
 */
export type OutlineField = {
  columns: number;
  rows: number;
  cell: number;
  origin: [number, number];
  distances: Float32Array;
  /**
   * Signed distance to the outline per cell: the inside distance where `distances` is positive, minus
   * the distance to the nearest inside cell elsewhere. The bake clips the cloud softly by it.
   */
  signed: Float32Array;
  /** The largest distance in the field: how far the middle lies from the outline. */
  deepest: number;
};

/**
 * A filled outline turned into the coarse support of a cumulus, ready to bake into a density volume
 * (see `bakeShader`). All lengths are local meters. The spheres are never seen: the bake blends them
 * into one body, warps it and displaces its surface by billows at the scale of the spheres themselves.
 */
export type CloudShape = {
  plane: StrokePlane;
  field: OutlineField;
  /** The support's spheres, four floats each: center x, y, z and radius, the largest first. See `cloudSpheres`. */
  spheres: Float32Array;
  /**
   * Per sphere, 1 where it is one of the cloud's heads, the big domes of its crown, which the bake
   * blends thinly so creases stay between them, and 0 where it belongs to the thickly blended body.
   */
  heads: Uint8Array;
  /** Half size of the baked volume around the local origin, a whole number of majorant cells on every axis. */
  halfExtent: Vec3;
  /** Local height of the flat base; nothing exists below it. */
  baseY: number;
  /** Bounds of the support, clipped at the base: what the selection frame shows. */
  tightMin: Vec3;
  tightMax: Vec3;
  /** Size of the cloud's finest detail; the render's detail noise scales with it. */
  radius: number;
  seed: number;
  /**
   * Maps the volume's local meters to the meters the spheres and field were generated in: the
   * identity until a stretched cloud is settled (`stretchShape`), then the stretch's inverse.
   */
  unstretch: Mat3;
};

/** A stroke turned into a shape plus where its local origin sits in the world. */
export type StrokeCloud = { shape: CloudShape; origin: Vec3 };

/** Edge of one density voxel in meters, the same for every cloud, so clouds of any size get the same detail. */
export const VOXEL_METERS = 10;

/** Voxels along each edge of a majorant cell; a cloud's volume is a whole number of cells. */
export const CELL_VOXELS = 8;

/** Most the bake's warp moves a point and most its billows lift the surface, in meters; the bake clamps both. */
export const WARP_LIMIT = 50;
export const HEIGHT_LIMIT = 80;

/** How far past its spheres the cloud's surface can reach after the bake, in meters; the baked volume reaches that far. */
export const SURFACE_REACH = WARP_LIMIT + HEIGHT_LIMIT + VOXEL_METERS;

/** How far the body's spheres blend into each other, as a share of the smaller radius: thickly, into one body. */
export const BODY_BLEND = 0.5;

/** How far heads blend into the body and into each other, as a share of the smaller radius: thinly, so creases stay. */
export const HEAD_BLEND = 0.12;

/** How softly the outline clips the support, in meters. */
export const CLIP_SOFTNESS = 40;

/** Size of the finest detail the render's noise carves, in meters: about the finest the voxels show. */
export const DETAIL_SIZE = VOXEL_METERS * 2;

/** Field cells along the longer side of the filled area. */
const FIELD_CELLS = 192;

/** Margin of the outline field around the outline, in meters, so the bake's soft clip has room; at most 32 cells. */
const OUTLINE_MARGIN = 100;

/**
 * Fills a stroke with the support of a cumulus (`cloudSpheres`). On the cloud layer seen from above
 * the closed stroke is the cloud's footprint. On an upright plane it is the cloud's top edge: the
 * base is flat at the stroke's lowest point, and the outline closes straight down from the stroke's
 * ends to the base and along it, so the cloud stands on its base across its whole width. An outline
 * that encloses almost no area (an open line) becomes a band `thickness` wide on each side of the line.
 *
 * @param points the stroke in world meters, already on its plane, at least two points
 * @param right the horizontal unit vector that becomes the cloud's local x axis
 * @param thickness half the width a thin line grows into, in meters
 * @param maxTower cap on a thermal's radius in meters, which bounds the cloud's height and depth
 */
export function shapeFromStroke(
  points: Vec3[],
  plane: StrokePlane,
  right: Vec3,
  thickness: number,
  seed: number,
  maxTower = Infinity
): StrokeCloud {
  const wall = plane === 'wall';
  const depthAxis: Vec3 = [-right[2], 0, right[0]];
  // Plane coordinates: a along `right`; b up on a wall, along the depth axis on the cloud layer.
  const toPlane = (point: Vec3): [number, number] => [
    point[0] * right[0] + point[2] * right[2],
    wall ? point[1] : point[0] * depthAxis[0] + point[2] * depthAxis[2]
  ];
  const outline = points.map(toPlane);
  const baseY = wall ? Math.min(...points.map((point) => point[1])) : points[0][1];
  const field = outlineField(outline, thickness, wall ? baseY : undefined);
  const depth = wall ? points[0][0] * depthAxis[0] + points[0][2] * depthAxis[2] : 0;
  // Spheres come out in world-aligned coordinates: x along `right`, world height, z along the depth axis.
  const { spheres, heads } = cloudSpheres(field, plane, baseY, depth, maxTower, seed);

  // The local origin sits in the middle of the support's bounds above the base; spheres and field move
  // along with it. A sphere whose center lies below the base reaches only as wide as its cut.
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < spheres.length; i += 4) {
    const below = Math.max(0, baseY - spheres[i + 1]);
    const across = Math.sqrt(Math.max(0, spheres[i + 3] ** 2 - below ** 2));
    for (let axis = 0; axis < 3; axis++) {
      const reach = axis === 1 ? spheres[i + 3] : across;
      low[axis] = Math.min(low[axis], spheres[i + axis] - reach);
      high[axis] = Math.max(high[axis], spheres[i + axis] + reach);
    }
  }

  low[1] = Math.max(low[1], baseY);
  const middle = scale(add(low, high), 0.5);
  for (let i = 0; i < spheres.length; i += 4) {
    spheres[i] -= middle[0];
    spheres[i + 1] -= middle[1];
    spheres[i + 2] -= middle[2];
  }

  field.origin = [field.origin[0] - middle[0], field.origin[1] - (wall ? middle[1] : middle[2])];
  const tightMax = scale(sub(high, low), 0.5);
  return {
    origin: addScaled(addScaled(scale(right, middle[0]), depthAxis, middle[2]), [0, 1, 0], middle[1]),
    shape: {
      plane,
      field,
      spheres,
      heads,
      halfExtent: volumeExtent(tightMax),
      baseY: baseY - middle[1],
      tightMin: scale(tightMax, -1),
      tightMax,
      radius: DETAIL_SIZE,
      seed,
      unstretch: [1, 0, 0, 0, 1, 0, 0, 0, 1]
    }
  };
}

/**
 * The shape seen through a linear map: `toShape` takes the new local meters to the shape's. The
 * spheres stay as generated, stretched into ellipsoids, but the volume gets new bounds in whole
 * majorant cells, so baking it again gives voxels of `VOXEL_METERS` and fine detail of the usual
 * size. The new base is the bottom of the new bounds.
 */
export function stretchShape(shape: CloudShape, toShape: Mat3): CloudShape {
  const fromShape = invertMat3(toShape);
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
    mulMat3Vec(fromShape, [0, 1, 2].map((axis) => (i & (1 << axis) ? shape.tightMax : shape.tightMin)[axis]) as Vec3)
  );
  const tightMax = [0, 1, 2].map((axis) => Math.max(...corners.map((corner) => Math.abs(corner[axis])))) as Vec3;
  return {
    ...shape,
    halfExtent: volumeExtent(tightMax),
    baseY: -tightMax[1],
    tightMin: scale(tightMax, -1),
    tightMax,
    radius: shape.radius * Math.cbrt(Math.abs(determinant(fromShape))),
    unstretch: mulMat3(shape.unstretch, toShape)
  };
}

/**
 * Half extents of the baked volume around support bounds `tight`: as far as the bake can push the
 * surface past them (`SURFACE_REACH`) plus a voxel, rounded up so the volume spans whole majorant
 * cells and its voxels are `VOXEL_METERS` on every axis.
 */
function volumeExtent(tight: Vec3) {
  const cell = VOXEL_METERS * CELL_VOXELS;
  return tight.map((half) => (Math.ceil(((half + SURFACE_REACH + VOXEL_METERS) * 2) / cell) * cell) / 2) as Vec3;
}

/**
 * Builds the coarse support of a cumulus from spheres. Its surface never shows: the bake blends the
 * body's spheres thickly, warps the whole field and displaces it by billows at the scale of the
 * spheres themselves (`bakeShader`). What the support decides is where the cloud's mass is, its flat
 * base, its thermals and its crown.
 *
 * The body is a few thermals standing on the flat base (`wallTowers`, `groundTowers`), each a column of
 * spheres that shrink upward and lean a little, rising out of a low dome (`addDomes`) that joins it to
 * its neighbours into one body; seen from above, the towers fall off in height from one or two
 * dominant ones. Spheres then fill the core of the outline the towers leave bare (`fillOutline`), so the
 * cloud fills whatever area was drawn. The body stays inside the outline by `HEAD_ROOM` of its radii,
 * room for the crown: a few heads, large spheres the bake blends thinly so creases stay between them,
 * along the top edge of an outline drawn from the side (`crownHeads`) and on the body's upper surface
 * (`growHeads`); the top sphere of each tower counts as a head too.
 *
 * Returns center and radius per sphere in world-aligned meters (x along the stroke's right, world
 * height, z along the depth axis), the largest first, and which spheres are heads. The same field and
 * seed give the same spheres.
 */
export function cloudSpheres(
  field: OutlineField,
  plane: StrokePlane,
  baseY: number,
  depth: number,
  maxTower: number,
  seed: number
) {
  const wall = plane === 'wall';
  const random = mulberry32(seed);
  const set = createSphereSet();
  // Whether a sphere's outline, as the stroke's plane sees it, stays inside the fill: its center and
  // the four ends of its disc. Seen from the side, the base cuts the disc's lower end.
  const fits = (a: number, b: number, r: number) => {
    const bottom = wall ? Math.max(b - r, baseY + field.cell) : b - r;
    return (
      insideFill(field, a, b) &&
      insideFill(field, a - r, wall ? Math.max(b, baseY + field.cell) : b) &&
      insideFill(field, a + r, wall ? Math.max(b, baseY + field.cell) : b) &&
      insideFill(field, a, b + r) &&
      insideFill(field, a, bottom)
    );
  };
  // Whether a tower's dome, `spread` wide and `height` tall above the base around plane point
  // `(a, b)`, stays inside the fill: seen from the side its arc, seen from above its footprint.
  const domeFits = (a: number, b: number, spread: number, height: number) => {
    if (!wall) {
      return fits(a, b, spread);
    }

    return [-1, -0.7, 0, 0.7, 1].every((t) =>
      insideFill(field, a + t * spread, baseY + Math.max(field.cell, height * (1 - t * t)))
    );
  };

  const towers = wall
    ? wallTowers(set, field, baseY, depth, maxTower, fits, random)
    : groundTowers(set, field, baseY, maxTower, fits, random);
  addDomes(set, towers, baseY, domeFits);
  fillOutline(set, field, plane, baseY, depth, maxTower, random);

  const area = field.distances.reduce((count, distance) => count + (distance > 0 ? 1 : 0), 0) * field.cell ** 2;
  const cap = Math.round(Math.min(MAX_HEADS, Math.max(MIN_HEADS, Math.sqrt(area) / HEAD_PER_METERS)));
  if (wall) {
    crownHeads(set, field, baseY, depth, maxTower, cap, random);
    // The crown makes the silhouette; more heads on the body's front, back and top face the camera.
    growHeads(set, baseY, Math.ceil(cap / 2), (x, y, _z, r) => fits(x, y, r), random);
  } else {
    growHeads(set, baseY, cap, (x, _y, z, r) => fits(x, z, r), random);
  }

  return set.sorted();
}

/**
 * Stands thermals on the base of an outline drawn from the side, whose top edge is the cloud's top.
 * Every column of the fill is a place a tower could stand, tallest first: a tower rises from the
 * fill's bottom to `HEAD_ROOM` below its top, `TOWER_ASPECT` makes it about as wide as it is tall,
 * and it keeps `TOWER_SPACING` from the towers already standing. Each stands at a random depth near
 * the stroke's plane, and a second pass stands another row in front and behind, so the cloud is
 * about as deep as its towers are wide. A tower leaves `HEAD_ROOM` inside the outline on every side;
 * one that does not fit shrinks until it does, but no thinner than the slenderest thermal of its
 * height allows (and never needs to be wider than `maxTower`): slender columns would read as fingers,
 * and where none fits, `fillOutline` fills in.
 */
function wallTowers(
  set: SphereSet,
  field: OutlineField,
  baseY: number,
  depth: number,
  maxTower: number,
  fits: (a: number, b: number, r: number) => boolean,
  random: () => number
) {
  const { columns, rows, cell, origin, distances } = field;
  const tops = new Float64Array(columns).fill(-Infinity);
  const bottoms = new Float64Array(columns).fill(Infinity);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (distances[row * columns + column] > 0) {
        tops[column] = Math.max(tops[column], origin[1] + row * cell);
        bottoms[column] = Math.min(bottoms[column], origin[1] + row * cell);
      }
    }
  }

  const places = Array.from({ length: columns }, (_, column) => column)
    .filter((column) => tops[column] > bottoms[column])
    .map((column) => ({ column, rank: (tops[column] - bottoms[column]) * (1 + 0.2 * random()) }))
    .sort((p, q) => q.rank - p.rank);
  const towers: Tower[] = [];
  // A second pass stands more towers in front of and behind the first row.
  for (const { column } of [...places, ...places]) {
    const a = origin[0] + column * cell;
    // A fill reaching down to the base stands on it; one whose bottom hangs higher, as under the
    // lobes of a heart, starts there.
    const onBase = bottoms[column] < baseY + cell * 2;
    const foot = onBase ? baseY : bottoms[column];
    const aspect = between(random, TOWER_ASPECT);
    const lean = leanOf(random);
    const offset = random() * 2 - 1;
    const slenderest = Math.min(maxTower, Math.max(MIN_TOWER, (tops[column] - foot) / (2 * TOWER_ASPECT[1])));
    for (let r = Math.min(maxTower, (tops[column] - foot) / (2 * aspect)); r >= slenderest; r *= SHRINK) {
      const z = depth + offset * DEPTH_SPREAD * r;
      if (towers.some((tower) => (tower.x - a) ** 2 + (tower.z - z) ** 2 < (TOWER_SPACING * (tower.r + r)) ** 2)) {
        continue;
      }

      const spheres = towerColumn([a, z], onBase ? foot : foot + r * 0.5, tops[column], r, lean, random);
      if (spheres.every(([x, y, , radius]) => fits(x, y, radius * (1 + HEAD_ROOM)))) {
        towers.push({ x: a, z, r, onBase });
        spheres.forEach(([x, y, sphereZ, radius], i) => set.add(x, y, sphereZ, radius, i === spheres.length - 1, r));
        break;
      }
    }
  }

  return towers;
}

/** Where a thermal stands on the base, its radius, and whether its foot stands on the base at all. */
type Tower = { x: number; z: number; r: number; onBase: boolean };

/**
 * Stands thermals on a footprint drawn from above. Its size sets one number for the whole cloud: the
 * main thermal's radius, `TOWER_SCALE` times the square root of its area, capped at `maxTower`. One
 * or two dominant towers take random spots where they fit; lower, smaller ones then stand wherever
 * the footprint is still bare, the lower the farther they are from the dominant ones (`HEAP_REACH`),
 * so the cloud heaps up around its main thermals instead of evening out into a plateau, and most
 * towers are small. A tower covers the footprint `COVER` of its radii around it, as far as its dome
 * closes up with its neighbours'. A tower that does not fit inside the footprint with `HEAD_ROOM`
 * shrinks until it does; the strip along the edge where none fits is left to the heads and billows.
 */
function groundTowers(
  set: SphereSet,
  field: OutlineField,
  baseY: number,
  maxTower: number,
  fits: (a: number, b: number, r: number) => boolean,
  random: () => number
) {
  const { columns, cell, origin, distances } = field;
  const inside = Array.from({ length: distances.length }, (_, i) => i).filter((i) => distances[i] > 0);
  const pointOf = (i: number): [number, number] => [
    origin[0] + (i % columns) * cell,
    origin[1] + Math.floor(i / columns) * cell
  ];
  const main = Math.min(maxTower, TOWER_SCALE * Math.sqrt(inside.length * cell * cell));
  const towers: Tower[] = [];
  const covered = new Uint8Array(distances.length);
  // Towers by cell of a coarse grid, so a spot only checks its spacing against the towers near it.
  const near = new Map<number, Tower[]>();
  const key = (i: number, j: number) => (i + 4096) * 8192 + (j + 4096);
  let widest = 0;
  const stand = (tower: Tower) => {
    towers.push(tower);
    widest = Math.max(widest, tower.r);
    const at = key(Math.floor(tower.x / TOWER_GRID), Math.floor(tower.z / TOWER_GRID));
    const list = near.get(at);
    if (list) {
      list.push(tower);
    } else {
      near.set(at, [tower]);
    }
  };
  const crowded = (a: number, b: number, r: number) => {
    const reach = TOWER_SPACING * (r + widest);
    for (let j = Math.floor((b - reach) / TOWER_GRID); j <= Math.floor((b + reach) / TOWER_GRID); j++) {
      for (let i = Math.floor((a - reach) / TOWER_GRID); i <= Math.floor((a + reach) / TOWER_GRID); i++) {
        for (const tower of near.get(key(i, j)) ?? []) {
          if ((tower.x - a) ** 2 + (tower.z - b) ** 2 < (TOWER_SPACING * (tower.r + r)) ** 2) {
            return true;
          }
        }
      }
    }

    return false;
  };

  // Marks the footprint within `reach` of plane point `(a, b)` covered.
  const cover = (a: number, b: number, reach: number) => {
    const span = Math.ceil(reach / cell);
    const [column, row] = [Math.round((a - origin[0]) / cell), Math.round((b - origin[1]) / cell)];
    for (let j = Math.max(0, row - span); j <= Math.min(field.rows - 1, row + span); j++) {
      for (let i = Math.max(0, column - span); i <= Math.min(columns - 1, column + span); i++) {
        if ((i - column) ** 2 + (j - row) ** 2 <= span * span) {
          covered[j * columns + i] = 1;
        }
      }
    }
  };

  // Tries random spots for a tower `height` tall, close enough to `around` to cover it or anywhere
  // inside, shrinking it until it fits; it keeps its height, up to the slenderest thermal's. A tower
  // that stands covers the footprint `COVER` of its radii around.
  const place = (radius: number, height: number, around?: [number, number]) => {
    const lean = leanOf(random);
    for (let r = radius; r >= MIN_TOWER; r *= SHRINK) {
      for (let attempt = 0; attempt < PLACE_TRIES; attempt++) {
        const angle = random() * Math.PI * 2;
        const reach = r * COVER * Math.sqrt(random());
        const [a, b] = around
          ? [around[0] + Math.cos(angle) * reach, around[1] + Math.sin(angle) * reach]
          : pointOf(inside[Math.floor(random() * inside.length)]);
        if (!fits(a, b, r * (1 + HEAD_ROOM)) || crowded(a, b, r)) {
          continue;
        }

        stand({ x: a, z: b, r, onBase: true });
        const top = baseY + Math.min(height, 2 * r * TOWER_ASPECT[1]);
        const column = towerColumn([a, b], baseY, top, r, lean, random);
        column.forEach(([x, y, z, sphere], i) => set.add(x, y, z, sphere, i === column.length - 1, r));
        cover(a, b, r * COVER);
        return true;
      }
    }

    return false;
  };

  const shares = [between(random, [0.85, 1])];
  if (random() < 0.5) {
    shares.push(between(random, [0.55, 0.8]));
  }

  for (const share of shares) {
    place(main * share, 2 * main * share * between(random, MAIN_ASPECT));
  }

  // The rest stand lower the farther they are from the dominant towers, around which the cloud
  // heaps up, and as wide as their height makes them.
  const dominant = towers.slice();
  for (const i of shuffle(inside, random)) {
    if (covered[i]) {
      continue;
    }

    const [a, b] = pointOf(i);
    const height = Math.max(
      0,
      ...dominant.map(
        (tower) =>
          tower.r * 2 * MAIN_ASPECT[0] * Math.exp(-Math.hypot(tower.x - a, tower.z - b) / (tower.r * HEAP_REACH))
      )
    );
    const tall = height * between(random, [0.6, 1]);
    // Where not even the thinnest tower fits, the spot and its surroundings are left to the heads.
    if (!place(tall / (2 * between(random, LOW_ASPECT)), tall, [a, b])) {
      cover(a, b, MIN_TOWER * COVER);
    }
  }

  return towers;
}

/**
 * The spheres of one thermal standing at plane point `at` (x and depth) from height `foot`, with
 * room for heads up to `top`. A tower no taller than wide is one sphere whose top lies `HEAD_ROOM` of
 * its radius below `top`; a wide one sits low, cut by the base into a dome. A taller tower is a column
 * whose spheres shrink upward by `TOWER_TAPER` each, down to `TOWER_TOP` of the lowest, every one
 * centered on the top of the one below it and drifting sideways by `lean` per meter of height; the
 * last one sits `HEAD_ROOM` of its radius below `top`.
 */
function towerColumn(
  at: [number, number],
  foot: number,
  top: number,
  r: number,
  lean: [number, number],
  random: () => number
) {
  const column: [number, number, number, number][] = [];
  if (top - foot <= 2 * r) {
    return [[at[0], top - (1 + HEAD_ROOM) * r, at[1], r]];
  }

  let y = foot;
  let radius = r;
  for (;;) {
    const x = at[0] + lean[0] * (y - foot);
    const z = at[1] + lean[1] * (y - foot);
    if (y + (1 + HEAD_ROOM) * radius >= top) {
      column.push([x, top - (1 + HEAD_ROOM) * radius, z, radius]);
      break;
    }

    column.push([x, y, z, radius]);
    y += radius;
    radius = Math.max(r * TOWER_TOP, radius * between(random, TOWER_TAPER));
  }

  return column;
}

/**
 * Spreads every tower's foot into a low dome: a sphere cut by the base, `BODY_SPREAD` of the tower's
 * radius wide and `BODY_HEIGHT` of it tall, as a thermal spreads out where it condenses. The domes of
 * neighbouring towers overlap into one body whose top dips into saddles between them, so no gap
 * reaches down to the base. A dome that does not fit inside the outline (`fits`) narrows, down to the
 * tower's own width.
 */
function addDomes(
  set: SphereSet,
  towers: Tower[],
  baseY: number,
  fits: (x: number, z: number, spread: number, height: number) => boolean
) {
  for (const { x, z, r } of towers.filter((tower) => tower.onBase)) {
    const height = r * BODY_HEIGHT;
    for (let spread = r * BODY_SPREAD; spread > r; spread *= 0.9) {
      if (fits(x, z, spread, height)) {
        // The sphere through the dome's rim on the base and its top.
        const radius = (spread * spread + height * height) / (2 * height);
        set.add(x, baseY + height - radius, z, radius, false, r);
        break;
      }
    }
  }
}

/**
 * Fills the core of the outline the towers and domes leave bare, as the stroke's plane sees it, with
 * more spheres of the body, so the cloud fills whatever area was drawn however the towers fit: the
 * deepest bare spot first, with a sphere that leaves `HEAD_ROOM` of its radius to the outline, up to
 * `maxTower`, but none smaller than `FILL_CORE` of the first filler: the rim is left to the heads.
 * Seen from the side, heads stand no lower than `HEAD_HIGH` of the outline's height, so below that
 * fillers reach the outline and fill it down to `MIN_FILL`. A filler seen from the side stands close
 * to the stroke's plane (`FILL_DEPTH_SPREAD`); seen from above it is a dome cut by the base.
 */
function fillOutline(
  set: SphereSet,
  field: OutlineField,
  plane: StrokePlane,
  baseY: number,
  depth: number,
  maxTower: number,
  random: () => number
) {
  const wall = plane === 'wall';
  const { columns, rows, cell, origin, distances } = field;
  const covered = new Uint8Array(distances.length);
  let smallest = MIN_FILL;
  let top = -Infinity;
  for (let i = 0; i < distances.length; i++) {
    if (distances[i] > 0) {
      top = Math.max(top, origin[1] + Math.floor(i / columns) * cell);
    }
  }

  const headLine = wall ? baseY + HEAD_HIGH * (top - baseY) : -Infinity;
  // Marks the cells inside the disc a sphere covers in the plane: seen from above, where it stands above the base.
  const cover = (x: number, y: number, z: number, r: number) => {
    const reach = wall ? r : Math.sqrt(Math.max(0, r * r - Math.max(0, baseY - y) ** 2));
    const [a, b] = wall ? [x, y] : [x, z];
    const i0 = Math.max(0, Math.floor((a - reach - origin[0]) / cell));
    const i1 = Math.min(columns - 1, Math.ceil((a + reach - origin[0]) / cell));
    const j0 = Math.max(0, Math.floor((b - reach - origin[1]) / cell));
    const j1 = Math.min(rows - 1, Math.ceil((b + reach - origin[1]) / cell));
    for (let j = j0; j <= j1; j++) {
      const dy = origin[1] + j * cell - b;
      for (let i = i0; i <= i1; i++) {
        const dx = origin[0] + i * cell - a;
        if (dx * dx + dy * dy < reach * reach) {
          covered[j * columns + i] = 1;
        }
      }
    }
  };

  for (let i = 0; i < set.count(); i++) {
    const [x, y, z, r] = set.sphere(i);
    cover(x, y, z, r);
  }

  let inside = 0;
  for (const distance of distances) {
    inside += distance > 0 ? 1 : 0;
  }

  const order = new Uint32Array(inside);
  for (let i = 0, k = 0; i < distances.length; i++) {
    if (distances[i] > 0) {
      order[k++] = i;
    }
  }

  order.sort((p, q) => distances[q] - distances[p]);
  for (const i of order) {
    if (covered[i]) {
      continue;
    }

    const a = origin[0] + (i % columns) * cell;
    const b = origin[1] + Math.floor(i / columns) * cell;
    const crowned = b > headLine;
    const r = Math.min(maxTower, distances[i] / (crowned ? 1 + HEAD_ROOM : 1));
    if (r < (crowned ? smallest : MIN_FILL) && set.count() > 0) {
      continue;
    }

    smallest = Math.max(smallest, r * FILL_CORE);
    const radius = Math.max(r, MIN_FILL);
    const [x, y, z] = wall
      ? [a, b, depth + (random() * 2 - 1) * FILL_DEPTH_SPREAD * radius]
      : [a, baseY - radius * 0.3, b];
    set.add(x, y, z, radius, false, radius);
    cover(x, y, z, radius);
  }
}

/**
 * Crowns a cloud drawn from the side with heads along the top of its outline: from the highest point
 * of the outline down its sides to `HEAD_HIGH` of its height, each head a sphere touching the outline
 * from inside, as large as `CROWN_SHARE` of the cloud's thickness at the top and smaller down the
 * sides, so the silhouette's top breaks up into a few big domes with creases between them, below the
 * stroke between heads. Heads keep `HEAD_SPACING` from each other and stand at random depths near the
 * stroke's plane; there are at most `cap`.
 */
function crownHeads(
  set: SphereSet,
  field: OutlineField,
  baseY: number,
  depth: number,
  maxTower: number,
  cap: number,
  random: () => number
) {
  const { columns, rows, cell, origin, distances } = field;
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= columns || j >= rows ? 0 : distances[j * columns + i]);
  let top = -Infinity;
  const edge: { i: number; j: number; b: number }[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      if (at(i, j) > 0 && (at(i - 1, j) === 0 || at(i + 1, j) === 0 || at(i, j + 1) === 0)) {
        const b = origin[1] + j * cell;
        edge.push({ i, j, b });
        top = Math.max(top, b);
      }
    }
  }

  const lowest = baseY + HEAD_HIGH * (top - baseY);
  const thickness = Math.min(maxTower, field.deepest);
  const heads: [number, number, number][] = [];
  const order = edge
    .filter(({ b }) => b > lowest)
    .map((spot) => ({ ...spot, rank: spot.b + (random() - 0.5) * thickness * 0.3 }))
    .sort((p, q) => q.rank - p.rank);
  for (const { i, j, b } of order) {
    if (heads.length >= cap) {
      break;
    }

    // Inward along the field's gradient; heads shrink down the sides.
    const gradient = [at(i + 1, j) - at(i - 1, j), at(i, j + 1) - at(i, j - 1)];
    const length = Math.hypot(gradient[0], gradient[1]) || 1;
    const inward = [gradient[0] / length, gradient[1] / length];
    const share = CROWN_SHARE[1] + (CROWN_SHARE[0] - CROWN_SHARE[1]) * ((top - b) / Math.max(top - lowest, 1));
    let r = thickness * share * between(random, [0.85, 1.15]);
    let a = 0;
    let c = 0;
    for (let pass = 0; pass < 3; pass++) {
      a = origin[0] + i * cell + inward[0] * r;
      c = b + inward[1] * r;
      r = Math.min(r, fieldDistance(field, a, c) / HEAD_FIT);
    }

    if (r < MIN_HEAD || heads.some(([x, y, hr]) => Math.hypot(x - a, y - c) < HEAD_SPACING * (hr + r))) {
      continue;
    }

    heads.push([a, c, r]);
    set.add(a, c, depth + (random() * 2 - 1) * DEPTH_SPREAD * 0.3 * r, r, true, r);
  }
}

/**
 * Puts up to `cap` heads on the body's upper surface: spheres `HEAD_SHARE` of the size of the tower or
 * filler they grow on (never larger than that sphere allows), on its top and sides down to
 * `HEAD_LOWEST`, sunk `HEAD_SUNK` into it. Of the spots that fit, the highest crown each sphere. A head
 * fits when `HEAD_FIT` of its disc lies inside the outline (`fits`), it stands out of the body (neither
 * its center nor its outer pole lies in another sphere), keeps `HEAD_SPACING` from the other heads and
 * stands above `HEAD_HIGH` of the body's height. The body's spheres, largest first, get up to
 * `HEADS_PER_PARENT` each.
 */
function growHeads(
  set: SphereSet,
  baseY: number,
  cap: number,
  fits: (x: number, y: number, z: number, r: number) => boolean,
  random: () => number
) {
  const body = Array.from({ length: set.count() }, (_, i) => i).sort((p, q) => set.radius(q) - set.radius(p));
  const heads: number[] = [];
  const top = Math.max(...body.map((i) => set.sphere(i)[1] + set.radius(i)));
  const lowest = baseY + HEAD_HIGH * (top - baseY);
  // Whether the point lies in a sphere other than `parent`.
  const buried = (point: Vec3, parent: number) =>
    set.some(point[0], point[1], point[2], 0, (other) => other !== parent && set.contains(other, point));
  for (const parent of body) {
    if (heads.length >= cap) {
      break;
    }

    const [px, py, pz, pr] = set.sphere(parent);
    // Heads take after the thermal; a small sphere of its column bears no head larger than itself.
    const size = Math.min(set.root(parent), pr / HEAD_SHARE[1]);
    if (size * HEAD_SHARE[0] < MIN_HEAD) {
      continue;
    }

    const spots: { x: number; y: number; z: number; r: number; height: number }[] = [];
    for (let attempt = 0; attempt < HEAD_TRIES; attempt++) {
      const ny = HEAD_LOWEST + (1 - HEAD_LOWEST) * random();
      const angle = random() * Math.PI * 2;
      const nx = Math.sqrt(1 - ny * ny) * Math.cos(angle);
      const nz = Math.sqrt(1 - ny * ny) * Math.sin(angle);
      const r = size * between(random, HEAD_SHARE);
      const reach = pr + r * (1 - 2 * between(random, HEAD_SUNK));
      const [x, y, z] = [px + nx * reach, py + ny * reach, pz + nz * reach];
      const pole: Vec3 = [x + nx * r, y + ny * r, z + nz * r];
      if (
        y < Math.max(baseY + HEAD_BASE * size, lowest) ||
        !fits(x, y, z, r * HEAD_FIT) ||
        buried(pole, parent) ||
        buried([x, y, z], parent)
      ) {
        continue;
      }

      spots.push({ x, y, z, r, height: y + r + (random() - 0.5) * r });
    }

    let grown = 0;
    for (const { x, y, z, r } of spots.sort((p, q) => q.height - p.height)) {
      if (grown >= HEADS_PER_PARENT || heads.length >= cap) {
        break;
      }

      const crowded = heads.some((head) => {
        const [hx, hy, hz, hr] = set.sphere(head);
        return (hx - x) ** 2 + (hy - y) ** 2 + (hz - z) ** 2 < (HEAD_SPACING * (hr + r)) ** 2;
      });
      if (!crowded) {
        heads.push(set.add(x, y, z, r, true, size));
        grown++;
      }
    }
  }
}

/** A random sideways drift of a tower per meter of height, up to `TOWER_LEAN`. */
function leanOf(random: () => number): [number, number] {
  const angle = random() * Math.PI * 2;
  const amount = random() * TOWER_LEAN;
  return [Math.cos(angle) * amount, Math.sin(angle) * amount];
}

/** The thinnest thermal, in meters. */
const MIN_TOWER = VOXEL_METERS * 4;

/** Seen from above, the main thermal's radius as a share of the square root of the footprint's area. */
const TOWER_SCALE = 0.28;

/**
 * Tower height over tower diameter, from cumulus humilis to mediocris: for towers seen from the side,
 * for the one or two dominant towers of a footprint, and for the lower ones around them.
 */
const TOWER_ASPECT = [0.75, 1.5] as const;
const MAIN_ASPECT = [1.1, 1.5] as const;
const LOW_ASPECT = [0.6, 1] as const;

/**
 * How far the cloud heaps up around a dominant tower seen from above: the lower towers around it are
 * at most as tall as the dominant one's lowest aspect allows, falling by a factor e every this many
 * of its radii, and randomly up to 40% lower still.
 */
const HEAP_REACH = 4;

/** Each sphere of a tower's column is this share of the one below it, and at least `TOWER_TOP` of the lowest. */
const TOWER_TAPER = [0.7, 0.85] as const;
const TOWER_TOP = 0.4;

/** Most a tower drifts sideways per meter it rises. */
const TOWER_LEAN = 0.25;

/** Room the body leaves inside the outline around its spheres for the heads, in the spheres' radii. */
const HEAD_ROOM = 0.6;

/** Two towers' centers stay this share of their radii's sum apart, so they merge only at their sides. */
const TOWER_SPACING = 0.6;

/** How far a tower seen from the side stands in front of or behind the stroke's plane, in its radii. */
const DEPTH_SPREAD = 0.8;

/** A tower's dome on the base: how far it spreads and how tall it stands, in the tower's radii. */
const BODY_SPREAD = 1.1;
const BODY_HEIGHT = 0.9;

/** A tower on a footprint covers it out to this many of its radii: about as far as its dome closes up with its neighbours'. */
const COVER = 0.9;

/** Cell of the grid that finds the towers near a spot on a footprint, in meters. */
const TOWER_GRID = 120;

/** A tower that does not fit shrinks by this factor and tries again; tries per size on a footprint. */
const SHRINK = 0.85;
const PLACE_TRIES = 24;

/** The smallest filler, in meters; fillers stop at `FILL_CORE` of the first one's radius, leaving the rim to heads. */
const MIN_FILL = VOXEL_METERS * 3;
const FILL_CORE = 0.35;

/**
 * How far a filler seen from the side stands in front of or behind the stroke's plane, in its radii:
 * little, so a large filler low in the cloud never bulges out in front of the body as a ball.
 */
const FILL_DEPTH_SPREAD = 0.1;

/** A crown head's radius as a share of the cloud's thickness, at the lowest heads and at the top. */
const CROWN_SHARE = [0.4, 0.7] as const;

/** A grown head's radius as a share of the size of the sphere it grows on, and the share of it sunk into that sphere. */
const HEAD_SHARE = [0.5, 0.7] as const;
const HEAD_SUNK = [0.4, 0.55] as const;

/** A head fits when this share of its disc lies inside the outline; the bake's soft clip rounds off the rest. */
const HEAD_FIT = 0.85;

/** Two heads keep their centers this share of their radii's sum apart. */
const HEAD_SPACING = 0.85;

/** Lowest a grown head sits on its sphere: the vertical part of the direction, about 6° below the equator. */
const HEAD_LOWEST = -0.1;

/** A head's center stands at least this many of its parent's size above the base, and above this share of the body's height. */
const HEAD_BASE = 0.5;
const HEAD_HIGH = 0.3;

/** Heads per cloud: one per this many meters of the square root of the outline's area, within these bounds. */
const HEAD_PER_METERS = 150;
const MIN_HEADS = 3;
const MAX_HEADS = 9;

/** Heads one body sphere grows, tries per body sphere, and the smallest head, in meters. */
const HEADS_PER_PARENT = 3;
const HEAD_TRIES = 48;
const MIN_HEAD = VOXEL_METERS * 4;

/** A random number in `[low, high)`. */
function between(random: () => number, [low, high]: readonly [number, number]) {
  return low + (high - low) * random();
}

/** The values in a seeded random order. */
function shuffle<T>(values: T[], random: () => number) {
  const result = values.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
}

/** Whether local plane point `(a, b)` lies inside the filled outline, by the nearest field cell. */
function insideFill(field: OutlineField, a: number, b: number) {
  const column = Math.round((a - field.origin[0]) / field.cell);
  const row = Math.round((b - field.origin[1]) / field.cell);
  return (
    column >= 0 &&
    row >= 0 &&
    column < field.columns &&
    row < field.rows &&
    field.distances[row * field.columns + column] > 0
  );
}

type SphereSet = ReturnType<typeof createSphereSet>;

/**
 * The spheres placed so far, indexed for asking which spheres come near a point. Spheres fall into
 * size classes by powers of two; each class has a hash grid with cells twice as large as its largest
 * sphere, so a sphere lands in at most eight cells.
 */
function createSphereSet() {
  const spheres: number[] = [];
  const heads: boolean[] = [];
  const roots: number[] = [];
  const classes = new Map<number, { cell: number; cells: Map<number, number[]>; members: number[] }>();
  let stamps = new Uint32Array(1024);
  let stamp = 0;
  // Cells within a thousand cells of the origin on each axis get distinct keys.
  const key = (i: number, j: number, k: number) => ((i + 1024) * 2048 + (j + 1024)) * 2048 + (k + 1024);

  return {
    count: () => heads.length,
    radius: (i: number) => spheres[i * 4 + 3],
    /** Radius of the tower sphere `i` belongs to, or its own for a filler or crown head. */
    root: (i: number) => roots[i],
    sphere: (i: number) => [spheres[i * 4], spheres[i * 4 + 1], spheres[i * 4 + 2], spheres[i * 4 + 3]] as const,

    /** Whether the point lies inside sphere `i`. */
    contains(i: number, point: Vec3) {
      const [x, y, z, r] = [spheres[i * 4], spheres[i * 4 + 1], spheres[i * 4 + 2], spheres[i * 4 + 3]];
      return (point[0] - x) ** 2 + (point[1] - y) ** 2 + (point[2] - z) ** 2 < r * r;
    },

    /** Adds a sphere of the tower of radius `root`, a head or part of the body, and returns its index. */
    add(x: number, y: number, z: number, r: number, head: boolean, root: number) {
      const index = heads.length;
      spheres.push(x, y, z, r);
      heads.push(head);
      roots.push(root);
      const size = Math.floor(Math.log2(r));
      let sizeClass = classes.get(size);
      if (!sizeClass) {
        sizeClass = { cell: 2 ** (size + 2), cells: new Map(), members: [] };
        classes.set(size, sizeClass);
      }

      sizeClass.members.push(index);
      const { cell, cells } = sizeClass;
      for (let i = Math.floor((x - r) / cell); i <= Math.floor((x + r) / cell); i++) {
        for (let j = Math.floor((y - r) / cell); j <= Math.floor((y + r) / cell); j++) {
          for (let k = Math.floor((z - r) / cell); k <= Math.floor((z + r) / cell); k++) {
            const list = cells.get(key(i, j, k));
            if (list) {
              list.push(index);
            } else {
              cells.set(key(i, j, k), [index]);
            }
          }
        }
      }

      return index;
    },

    /**
     * Whether `test` holds for any sphere whose bounds come within `reach` of the point. Tests each
     * such sphere once, and may test others too, so `test` must check the distance itself.
     */
    some(x: number, y: number, z: number, reach: number, test: (sphere: number) => boolean) {
      if (stamps.length < heads.length) {
        stamps = new Uint32Array(heads.length * 2);
        stamp = 0;
      }

      stamp++;
      for (const { cell, cells, members } of classes.values()) {
        const [i0, i1] = [Math.floor((x - reach) / cell), Math.floor((x + reach) / cell)];
        const [j0, j1] = [Math.floor((y - reach) / cell), Math.floor((y + reach) / cell)];
        const [k0, k1] = [Math.floor((z - reach) / cell), Math.floor((z + reach) / cell)];
        // A class with fewer spheres than the cells to look in is quicker to walk whole.
        if ((i1 - i0 + 1) * (j1 - j0 + 1) * (k1 - k0 + 1) > members.length) {
          for (const sphere of members) {
            if (test(sphere)) {
              return true;
            }
          }

          continue;
        }

        for (let i = i0; i <= i1; i++) {
          for (let j = j0; j <= j1; j++) {
            for (let k = k0; k <= k1; k++) {
              for (const sphere of cells.get(key(i, j, k)) ?? []) {
                if (stamps[sphere] !== stamp) {
                  stamps[sphere] = stamp;
                  if (test(sphere)) {
                    return true;
                  }
                }
              }
            }
          }
        }
      }

      return false;
    },

    /** The spheres, four floats each, and which of them are heads, the largest first. */
    sorted() {
      const order = Array.from({ length: heads.length }, (_, i) => i).sort((p, q) => spheres[q * 4 + 3] - spheres[p * 4 + 3]);
      const result = { spheres: new Float32Array(order.length * 4), heads: new Uint8Array(order.length) };
      order.forEach((sphere, i) => {
        result.spheres.set(spheres.slice(sphere * 4, sphere * 4 + 4), i * 4);
        result.heads[i] = heads[sphere] ? 1 : 0;
      });
      return result;
    }
  };
}

/** A small seeded generator of uniform numbers in [0, 1). */
function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Signed distance from local point `point` to the cloud's support, in meters, negative inside: the
 * field the bake starts from, before its warp and billows (see `supportShader`). The body's spheres
 * blend thickly (`BODY_BLEND`), the heads thinly into it (`HEAD_BLEND`), and the outline clips the
 * result softly (`CLIP_SOFTNESS`), so the distance outside the outline is at least the distance to the
 * outline. The bake moves this surface by at most `SURFACE_REACH`. Inside a stretched shape the
 * distance is in the generated meters.
 */
export function supportDistance(shape: CloudShape, point: Vec3) {
  const { spheres, heads, field, plane } = shape;
  const [x, y, z] = mulMat3Vec(shape.unstretch, point);
  let body = 1e9;
  let bodyNearest = 0;
  let crown = 1e9;
  let crownNearest = 0;
  for (let i = 0; i < spheres.length; i += 4) {
    const r = spheres[i + 3];
    const d = Math.hypot(x - spheres[i], y - spheres[i + 1], z - spheres[i + 2]) - r;
    if (heads[i / 4]) {
      const blend = HEAD_BLEND * (crownNearest > 0 ? Math.min(r, crownNearest) : r);
      crownNearest = d < crown ? r : crownNearest;
      crown = smoothMin(crown, d, blend);
    } else {
      const blend = BODY_BLEND * (bodyNearest > 0 ? Math.min(r, bodyNearest) : r);
      bodyNearest = d < body ? r : bodyNearest;
      body = smoothMin(body, d, blend);
    }
  }

  const support = smoothMin(body, crown, HEAD_BLEND * crownNearest);
  const outline = signedFieldDistance(field, x, plane === 'wall' ? y : z);
  return -smoothMin(-support, outline, CLIP_SOFTNESS);
}

/** Polynomial smooth minimum of two distances, rounding the crease between them over `k`; the bake uses the same. */
function smoothMin(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / Math.max(k, 1e-6);
  return Math.min(a, b) - h * h * k * 0.25;
}

/**
 * How far the local point lies inside the cloud's support, in meters: inside it (`supportDistance`)
 * and above the base; negative outside. The bake's warp and billows move the visible surface by up to
 * `SURFACE_REACH` either way, so it is close, not exact.
 */
export function cloudDepth(shape: CloudShape, point: Vec3) {
  return Math.min(-supportDistance(shape, point), point[1] - shape.baseY);
}

/** The field's distance at local plane point `(a, b)`, bilinear between cells and zero off the grid. */
export function fieldDistance(field: OutlineField, a: number, b: number) {
  return bilinear(field, field.distances, 0, a, b);
}

/**
 * The field's signed distance at local plane point `(a, b)` (`OutlineField.signed`): bilinear between
 * cells and far outside off the grid, as the bake reads it.
 */
export function signedFieldDistance(field: OutlineField, a: number, b: number) {
  return bilinear(field, field.signed, OFF_GRID, a, b);
}

/** Signed distance the bake assumes off the outline field's grid, in meters: far outside. */
export const OFF_GRID = -1000;

/** Bilinear lookup of per-cell `values` at local plane point `(a, b)`, `outside` off the grid. */
function bilinear(field: OutlineField, values: Float32Array, outside: number, a: number, b: number) {
  const x = (a - field.origin[0]) / field.cell;
  const y = (b - field.origin[1]) / field.cell;
  const i = Math.floor(x);
  const j = Math.floor(y);
  const at = (column: number, row: number) =>
    column < 0 || row < 0 || column >= field.columns || row >= field.rows ? outside : values[row * field.columns + column];
  const fx = x - i;
  const fy = y - j;
  const bottom = at(i, j) * (1 - fx) + at(i + 1, j) * fx;
  const top = at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx;
  return bottom * (1 - fy) + top * fy;
}

/**
 * Rasterizes the closed outline and measures every inside cell's distance to it with an exact
 * Euclidean distance transform, and every outside cell's distance to the fill for the signed field.
 * An outline that encloses almost no area is measured as a line instead: the field is `thickness`
 * minus the distance to the line. With `base` set, the outline closes straight down from its ends to
 * that height and along it, and the outline below that height plus a small band does not count as an
 * edge, so the distances stay large down to the base.
 */
export function outlineField(outline: [number, number][], thickness: number, base?: number): OutlineField {
  const closed: [number, number][] =
    base === undefined
      ? [...outline, outline[0]]
      : [...outline, [outline[outline.length - 1][0], base], [outline[0][0], base], outline[0]];
  const perimeter = closed
    .slice(1)
    .reduce((sum, end, i) => sum + Math.hypot(end[0] - closed[i][0], end[1] - closed[i][1]), 0);
  const encloses = Math.abs(signedArea(closed)) > perimeter * thickness * 0.6;
  const widen = encloses ? 0 : thickness;
  const as = outline.map(([a]) => a);
  const bs = outline.map(([, b]) => b);
  const [minA, maxA, minB, maxB] = [Math.min(...as), Math.max(...as), Math.min(...bs), Math.max(...bs)];
  const cell = Math.max(maxA - minA + widen * 2, maxB - minB + widen * 2, thickness) / FIELD_CELLS;
  const pad = widen + Math.max(cell * 2, Math.min(OUTLINE_MARGIN, cell * 32));
  const columns = Math.ceil((maxA - minA + pad * 2) / cell) + 1;
  const rows = Math.ceil((maxB - minB + pad * 2) / cell) + 1;
  const origin: [number, number] = [minA - pad, minB - pad];
  const distances = new Float32Array(columns * rows);
  const signed = new Float32Array(columns * rows);

  if (encloses) {
    const inside = fillPolygon(closed, columns, rows, origin, cell);
    const baseBand = (maxB - minB) * 0.06;
    const edge = new Uint8Array(columns * rows);
    for (let row = 0; row < rows; row++) {
      const below = base !== undefined && origin[1] + row * cell <= base + baseBand;
      for (let column = 0; column < columns; column++) {
        const index = row * columns + column;
        edge[index] = !inside[index] && !below ? 1 : 0;
      }
    }

    const squared = distanceTransform(edge, columns, rows);
    const outside = distanceTransform(inside, columns, rows);
    for (let index = 0; index < distances.length; index++) {
      // A cell next to the edge sits about half a cell from the outline itself.
      distances[index] = inside[index] ? Math.max(0, Math.sqrt(squared[index]) - 0.5) * cell : 0;
      signed[index] = inside[index] ? distances[index] : -Math.max(0, Math.sqrt(outside[index]) - 0.5) * cell;
    }
  } else {
    const line = new Uint8Array(columns * rows);
    for (let i = 1; i < outline.length; i++) {
      const [a0, b0] = outline[i - 1];
      const [a1, b1] = outline[i];
      const steps = Math.max(1, Math.ceil((Math.hypot(a1 - a0, b1 - b0) / cell) * 2));
      for (let step = 0; step <= steps; step++) {
        const t = step / steps;
        const column = Math.round((a0 + (a1 - a0) * t - origin[0]) / cell);
        const row = Math.round((b0 + (b1 - b0) * t - origin[1]) / cell);
        line[row * columns + column] = 1;
      }
    }

    const squared = distanceTransform(line, columns, rows);
    for (let index = 0; index < distances.length; index++) {
      signed[index] = widen - Math.sqrt(squared[index]) * cell;
      distances[index] = Math.max(0, signed[index]);
    }
  }

  let deepest = 0;
  for (const distance of distances) {
    deepest = Math.max(deepest, distance);
  }

  return { columns, rows, cell, origin, distances, signed, deepest };
}

/** Even-odd fill of a closed polygon at cell centers, one scanline per row. */
function fillPolygon(
  polygon: [number, number][],
  columns: number,
  rows: number,
  origin: [number, number],
  cell: number
) {
  const inside = new Uint8Array(columns * rows);
  for (let row = 0; row < rows; row++) {
    const b = origin[1] + row * cell;
    const crossings: number[] = [];
    for (let i = 1; i < polygon.length; i++) {
      const [a0, b0] = polygon[i - 1];
      const [a1, b1] = polygon[i];
      if (b0 > b !== b1 > b) {
        crossings.push(a0 + ((b - b0) / (b1 - b0)) * (a1 - a0));
      }
    }

    crossings.sort((x, y) => x - y);
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const first = Math.max(0, Math.ceil((crossings[k] - origin[0]) / cell));
      const last = Math.min(columns - 1, Math.floor((crossings[k + 1] - origin[0]) / cell));
      inside.fill(1, row * columns + first, row * columns + last + 1);
    }
  }

  return inside;
}

/**
 * Squared distance in cells from every cell to the nearest marked cell (Felzenszwalb and
 * Huttenlocher): exact, in two separable passes. Without marked cells every distance is infinite.
 */
function distanceTransform(marked: Uint8Array, columns: number, rows: number) {
  const result = new Float64Array(columns * rows);
  for (let index = 0; index < result.length; index++) {
    result[index] = marked[index] ? 0 : Infinity;
  }

  const size = Math.max(columns, rows);
  const line = new Float64Array(size);
  const out = new Float64Array(size);
  const hull = new Int32Array(size);
  const bounds = new Float64Array(size + 1);
  for (let column = 0; column < columns; column++) {
    for (let row = 0; row < rows; row++) {
      line[row] = result[row * columns + column];
    }

    transformLine(line, rows, out, hull, bounds);
    for (let row = 0; row < rows; row++) {
      result[row * columns + column] = out[row];
    }
  }

  for (let row = 0; row < rows; row++) {
    line.set(result.subarray(row * columns, (row + 1) * columns));
    transformLine(line, columns, out, hull, bounds);
    result.set(out.subarray(0, columns), row * columns);
  }

  return result;
}

/** One pass of the distance transform: the lower envelope of the parabolas rooted at `values`. */
function transformLine(values: Float64Array, count: number, out: Float64Array, hull: Int32Array, bounds: Float64Array) {
  let k = -1;
  for (let q = 0; q < count; q++) {
    if (values[q] === Infinity) {
      continue;
    }

    while (k >= 0) {
      const p = hull[k];
      const s = (values[q] + q * q - (values[p] + p * p)) / (2 * q - 2 * p);
      if (s > bounds[k]) {
        k++;
        hull[k] = q;
        bounds[k] = s;
        break;
      }

      k--;
    }

    if (k < 0) {
      k = 0;
      hull[0] = q;
      bounds[0] = -Infinity;
    }
  }

  if (k < 0) {
    out.fill(Infinity, 0, count);
    return;
  }

  bounds[k + 1] = Infinity;
  let j = 0;
  for (let q = 0; q < count; q++) {
    while (bounds[j + 1] < q) {
      j++;
    }

    const p = hull[j];
    out[q] = (q - p) * (q - p) + values[p];
  }
}

/** Shoelace area of a closed polygon; the sign follows the winding. */
function signedArea(polygon: [number, number][]) {
  let area = 0;
  for (let i = 1; i < polygon.length; i++) {
    area += polygon[i - 1][0] * polygon[i][1] - polygon[i][0] * polygon[i - 1][1];
  }

  return area / 2;
}
