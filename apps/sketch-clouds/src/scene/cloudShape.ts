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
 * The cloud's shape only asks it whether a point is inside; the distances time its condensing.
 */
export type OutlineField = {
  columns: number;
  rows: number;
  cell: number;
  origin: [number, number];
  distances: Float32Array;
  /** The largest distance in the field: how far the middle lies from the outline. */
  deepest: number;
};

/** A filled outline grown into spheres, ready to bake into a density volume. All lengths are local meters. */
export type CloudShape = {
  plane: StrokePlane;
  field: OutlineField;
  /**
   * The spheres whose union is the cloud body, four floats each: center x, y, z and radius, the
   * largest first. See `cloudSpheres`.
   */
  spheres: Float32Array;
  /**
   * How each sphere is flattened into an ellipsoid, four floats each: the unit axis it is flattened
   * along (the direction it grew out of its parent) and its half thickness along that axis as a
   * share of its radius, 1 for a round sphere. See `ellipsoidDepth`.
   */
  axes: Float32Array;
  /** Each sphere's level in the hierarchy: 0 for the towers, `n + 1` for a puff grown on a level `n` sphere. */
  levels: Uint8Array;
  /** Half size of the baked volume around the local origin, a whole number of majorant cells on every axis. */
  halfExtent: Vec3;
  /** Local height of the flat base; nothing exists below it. */
  baseY: number;
  /** Bounds of the cloud body, clipped at the base: what the selection frame shows. */
  tightMin: Vec3;
  tightMax: Vec3;
  /** Size of the cloud's finest puffs; the render's detail noise scales with it. */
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

/** Field cells along the longer side of the filled area. */
const FIELD_CELLS = 192;

/** The smallest puff, in meters: about the finest a sphere can be and still show in the voxels. Ends the hierarchy. */
export const MIN_SPHERE = VOXEL_METERS * 2;

/** Most spheres one cloud is made of; the smallest puffs are the ones left out past it. */
const MAX_SPHERES = 8192;

/**
 * Fills a stroke with a cumulus made of spheres (`cloudSpheres`). On the cloud layer seen from above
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
  const { spheres, axes, levels } = cloudSpheres(field, plane, baseY, depth, maxTower, seed);

  // The local origin sits in the middle of the body's bounds above the base; spheres and field move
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
  // The volume spans whole majorant cells, so its voxels are VOXEL_METERS on every axis.
  const halfExtent = roundToCells(tightMax);
  return {
    origin: addScaled(addScaled(scale(right, middle[0]), depthAxis, middle[2]), [0, 1, 0], middle[1]),
    shape: {
      plane,
      field,
      spheres,
      axes,
      levels,
      halfExtent,
      baseY: baseY - middle[1],
      tightMin: scale(tightMax, -1),
      tightMax,
      radius: MIN_SPHERE,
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
    halfExtent: roundToCells(tightMax),
    baseY: -tightMax[1],
    tightMin: scale(tightMax, -1),
    tightMax,
    radius: shape.radius * Math.cbrt(Math.abs(determinant(fromShape))),
    unstretch: mulMat3(shape.unstretch, toShape)
  };
}

/** Half extents around `tight` plus a voxel, rounded up so the volume spans whole majorant cells. */
function roundToCells(tight: Vec3) {
  const cell = VOXEL_METERS * CELL_VOXELS;
  return tight.map((half) => (Math.ceil(((half + VOXEL_METERS) * 2) / cell) * cell) / 2) as Vec3;
}

/**
 * Grows the spheres of a cumulus as a hierarchy of blobs on blobs (Bouthors and Neyret, "Modeling
 * Clouds Shape", 2004). The outline only answers whether a point lies inside it.
 *
 * Level 0 is a few thermals standing on the flat base (`wallTowers`, `groundTowers`): each a column
 * of spheres that shrink upward and lean a little, or a single sphere when the tower is no taller
 * than wide, rising out of a low dome (`addDomes`). The domes of neighbouring towers overlap into one
 * body, lower in the saddles between the towers, with no gap to the sky down to the base. Every later
 * level grows on the open surface of the level before it (`growPuffs`): children a random share of
 * their parent's size, sunk partly into it, on its top and sides, down to `MIN_SPHERE`. So puffs sit
 * on puffs like cauliflower, with furrows between them.
 *
 * Returns center and radius per sphere in world-aligned meters (x along the stroke's right, world
 * height, z along the depth axis), the largest first, with each sphere's flattening (see
 * `CloudShape.axes`) and level. The same field and seed give the same spheres.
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

  // A fill too small for any tower still gets one puff at its deepest point.
  if (set.count() === 0) {
    const deepest = field.distances.indexOf(field.deepest);
    const a = field.origin[0] + (deepest % field.columns) * field.cell;
    const b = field.origin[1] + Math.floor(deepest / field.columns) * field.cell;
    const r = Math.max(MIN_SPHERE, field.deepest);
    set.add(a, wall ? b : baseY, wall ? depth : b, r, 0, r);
  }

  growPuffs(set, baseY, (x, y, z, r) => (wall ? fits(x, y, r) : fits(x, z, r)), random);
  return set.sorted();
}

/**
 * Stands thermals on the base of an outline drawn from the side, whose top edge is the cloud's top.
 * Every column of the fill is a place a tower could stand, tallest first: a tower rises from the
 * fill's bottom to `PUFF_ROOM` below its top, `TOWER_ASPECT` makes it about as wide as it is tall,
 * and it keeps `TOWER_SPACING` from the towers already standing. Each stands at a random depth near
 * the stroke's plane, and a second pass stands another row in front and behind, so the cloud is
 * about as deep as its towers are wide. A tower leaves `PUFF_ROOM` for its puffs inside the outline
 * on every side; one that does not fit shrinks until it does, but never thinner than `TOWER_ASPECT`
 * allows: where only a slender column would fit, the puffs of the towers beside it fill in.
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
    // A tower may shrink to fit, but not into a column more slender than the slenderest thermal.
    const slenderest = Math.max(MIN_TOWER, (tops[column] - foot) / (2 * TOWER_ASPECT[1]));
    for (let r = Math.min(maxTower, (tops[column] - foot) / (2 * aspect)); r >= slenderest; r *= SHRINK) {
      const z = depth + offset * DEPTH_SPREAD * r;
      if (towers.some((tower) => Math.hypot(tower.x - a, tower.z - z) < TOWER_SPACING * (tower.r + r))) {
        continue;
      }

      const spheres = towerColumn([a, z], onBase ? foot : foot + r * 0.5, tops[column], r, lean, random);
      // The tower leaves room for its puffs inside the outline, on its sides as on its top.
      if (spheres.every(([x, y, , radius]) => fits(x, y, radius * (1 + PUFF_ROOM)))) {
        towers.push({ x: a, z, r, onBase });
        spheres.forEach(([x, y, sphereZ, radius]) => set.add(x, y, sphereZ, radius, 0, r));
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
 * closes up with its neighbours'. A tower that does not fit inside the footprint with room for its
 * puffs shrinks until it does; the strip along the edge where none fits is left to the puffs, so the
 * edge needs no small towers of its own.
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

  // Marks the footprint within `reach` of plane point `(a, b)` covered.
  const cover = (a: number, b: number, reach: number) => {
    const span = Math.ceil(reach / cell);
    const [column, row] = [Math.round((a - origin[0]) / cell), Math.round((b - origin[1]) / cell)];
    for (let j = Math.max(0, row - span); j <= Math.min(field.rows - 1, row + span); j++) {
      for (let i = Math.max(0, column - span); i <= Math.min(columns - 1, column + span); i++) {
        if (Math.hypot(i - column, j - row) <= span) {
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
        if (
          !fits(a, b, r * (1 + PUFF_ROOM)) ||
          towers.some((tower) => Math.hypot(tower.x - a, tower.z - b) < TOWER_SPACING * (tower.r + r))
        ) {
          continue;
        }

        towers.push({ x: a, z: b, r, onBase: true });
        const top = baseY + Math.min(height, 2 * r * TOWER_ASPECT[1]);
        for (const [x, y, z, sphere] of towerColumn([a, b], baseY, top, r, lean, random)) {
          set.add(x, y, z, sphere, 0, r);
        }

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
    // Where not even the thinnest tower fits, the spot and its surroundings are left to the puffs.
    if (!place(tall / (2 * between(random, LOW_ASPECT)), tall, [a, b])) {
      cover(a, b, MIN_TOWER * COVER);
    }
  }

  return towers;
}

/**
 * The spheres of one thermal standing at plane point `at` (x and depth) from height `foot`, with
 * room for its puffs up to `top`. A tower no taller than wide is one sphere whose top lies
 * `PUFF_ROOM` of its radius below `top`; a wide one sits low, cut by the base into a dome. A taller
 * tower is a column whose spheres shrink upward by `TOWER_TAPER` each, down to `TOWER_TOP` of the
 * lowest, every one centered on the top of the one below it and drifting sideways by `lean` per
 * meter of height; the last one sits `PUFF_ROOM` of its radius below `top`.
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
    return [[at[0], top - (1 + PUFF_ROOM) * r, at[1], r]];
  }

  let y = foot;
  let radius = r;
  for (;;) {
    const x = at[0] + lean[0] * (y - foot);
    const z = at[1] + lean[1] * (y - foot);
    if (y + (1 + PUFF_ROOM) * radius >= top) {
      column.push([x, top - (1 + PUFF_ROOM) * radius, z, radius]);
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
 * reaches down to the base. A dome hardly wider than its tower stays tucked under the puffs of the
 * tower's middle, so the cloud is widest there and not at its base. A dome that does not fit inside
 * the outline (`fits`) narrows, down to the tower's own width.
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
        set.add(x, baseY + height - radius, z, radius, 0, r);
        break;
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

/**
 * Grows the levels after the towers, one level at a time: every sphere of a level, largest first,
 * gets its children before any of them grows children of its own, so the fine puffs of one tower
 * never take the place of its neighbours' large ones. A child is `CHILD_SHARE` of its parent's
 * radius, or of its tower's on the tower's dome, and flattened along the direction it grows in to
 * `FLATTEN` of that, as Bouthors and Neyret flatten their blobs toward the surface below. The
 * direction lies on the parent's top or sides (no lower than `LOWEST_GROWTH`), and the child's center
 * sits along it so that `SUNK` of its thickness lies inside the parent.
 *
 * A child fits when it grows outward (its outer pole lies in no sphere), its center lies in no other
 * sphere, it keeps `PUFF_SPACING` from the spheres of about its size around it, so furrows stay
 * between puffs, `fits` accepts it and its center stands above the bare band along the base,
 * `BARE_BASE` of its tower's radius high, so the cloud's lower edge stays smooth. A parent stops
 * after `MISSES` failed children in a row: its open surface is full.
 *
 * Each level fills its parents' open surface that way, then keeps only `COVERAGE` of the children it
 * fitted, at random; the rest stay behind as ghosts that keep their spot free. So the first level
 * covers the towers almost whole and its outlines read from any side, while the finer levels lie on
 * it as a patchy texture; the third also thins out down the sides, to `SIDE_DENSITY` on vertical
 * ones. The first level may overlap a little and tries twice as long.
 */
function growPuffs(
  set: SphereSet,
  baseY: number,
  fits: (x: number, y: number, z: number, r: number) => boolean,
  random: () => number
) {
  let level = Array.from({ length: set.count() }, (_, i) => i);
  for (let depth = 1; depth <= COVERAGE.length && level.length > 0 && set.solid() < MAX_SPHERES; depth++) {
    const next: number[] = [];
    for (const parent of level.sort((p, q) => set.radius(q) - set.radius(p))) {
      const [px, py, pz, pr] = set.sphere(parent);
      const [ax, ay, az, flat] = set.axis(parent);
      const root = set.root(parent);
      // A tower's dome is far larger than its tower; its puffs take after the tower.
      const size = Math.min(pr, root);
      if (size * CHILD_SHARE[1] < MIN_SPHERE) {
        continue;
      }

      const misses = depth === 1 ? MISSES * 2 : MISSES;
      for (let missed = 0; missed < misses && set.solid() < MAX_SPHERES; ) {
        // Uniform heights give directions spread evenly over the band of the parent's surface.
        const ny = LOWEST_GROWTH + (1 - LOWEST_GROWTH) * random();
        const angle = random() * Math.PI * 2;
        const nx = Math.sqrt(1 - ny * ny) * Math.cos(angle);
        const nz = Math.sqrt(1 - ny * ny) * Math.sin(angle);
        // Puffs come no smaller than `MIN_SPHERE`, so small parents draw from the upper shares only.
        const r = size * between(random, [Math.max(CHILD_SHARE[0], MIN_SPHERE / size), CHILD_SHARE[1]]);
        const thickness = r * between(random, FLATTEN);
        // The parent's surface along the direction, on its own flattened ellipsoid.
        const along = nx * ax + ny * ay + nz * az;
        const surface = pr / Math.sqrt(1 - along * along + (along * along) / (flat * flat));
        const reach = surface + thickness * (1 - 2 * between(random, SUNK));
        const [x, y, z] = [px + nx * reach, py + ny * reach, pz + nz * reach];
        const pole: Vec3 = [x + nx * thickness, y + ny * thickness, z + nz * thickness];
        const spacing = PUFF_SPACING[depth === 1 ? 0 : 1];
        const blocked =
          y < baseY + BARE_BASE * root ||
          !fits(x, y, z, r) ||
          set.some(x, y, z, Math.max(r, spacing * r), (other) => {
            // A left-out puff only keeps its own level's spacing.
            const ghost = set.ghost(other);
            if (other === parent || (ghost && set.level(other) !== depth)) {
              return false;
            }

            const at = other * 4;
            const or = set.data[at + 3];
            const apart = Math.hypot(x - set.data[at], y - set.data[at + 1], z - set.data[at + 2]);
            if (or > r * SIMILAR_SIZE ? apart < or : apart < spacing * (r + or)) {
              return true;
            }

            // The pole lies within a radius of the center, so only near spheres can hold it.
            return !ghost && apart < or + r && set.contains(other, pole);
          });
        if (blocked) {
          missed++;
          continue;
        }

        // Finer levels cover only part of the open surface; the third thins out down the sides.
        const side = depth >= 3 ? SIDE_DENSITY + (1 - SIDE_DENSITY) * Math.max(0, ny) : 1;
        const kept = random() < COVERAGE[depth - 1] * side;
        const child = set.add(x, y, z, r, depth, root, [nx, ny, nz, thickness / r], !kept);
        if (kept) {
          next.push(child);
        }

        missed = 0;
      }
    }

    level = next;
  }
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

/** Room a tower leaves inside the outline around its spheres for the puffs that grow on them, in their radii. */
const PUFF_ROOM = 0.6;

/** Two towers' centers stay this share of their radii's sum apart, so they merge only at their sides. */
const TOWER_SPACING = 0.6;

/** How far a tower seen from the side stands in front of or behind the stroke's plane, in its radii. */
const DEPTH_SPREAD = 0.8;

/** A tower's dome on the base: how far it spreads and how tall it stands, in the tower's radii. */
const BODY_SPREAD = 1.1;
const BODY_HEIGHT = 0.9;

/**
 * A tower on a footprint covers it out to this many of its radii: about as far as its dome reaches
 * at the height of the bare band, so neighbouring domes close up below every puff.
 */
const COVER = 0.9;

/** A tower that does not fit shrinks by this factor and tries again; tries per size on a footprint. */
const SHRINK = 0.85;
const PLACE_TRIES = 24;

/** A puff's radius as a share of its parent's. */
const CHILD_SHARE = [0.3, 0.6] as const;

/** Share of a puff's thickness sunk inside its parent. */
const SUNK = [0.4, 0.6] as const;

/** A puff's half thickness along the direction it grows in, as a share of its radius. */
const FLATTEN = [0.5, 0.9] as const;

/** Lowest a puff grows on its parent: the vertical part of the direction, about 15° below the equator. */
const LOWEST_GROWTH = -0.26;

/**
 * Puffs of about the same size keep their centers this share of their radii's sum apart: on the
 * first level, which may overlap a little to cover the towers, and on the finer ones.
 */
const PUFF_SPACING = [0.6, 0.8] as const;

/** Share of the open surface each level after the towers covers; no level grows past the last. */
const COVERAGE = [1, 0.6, 0.3] as const;

/** How densely the third level covers a vertical side, as a share of how densely it covers a top. */
const SIDE_DENSITY = 0.5;

/** Height above the base, in radii of a puff's tower, below which no puff grows. */
const BARE_BASE = 0.4;

/** A sphere more than this many times a puff's radius is a parent-sized neighbour, not a peer. */
const SIMILAR_SIZE = 2;

/** Failed children in a row after which a parent's open surface counts as full; twice as many on the first level. */
const MISSES = 32;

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
 * The spheres grown so far, with their levels, indexed for asking which spheres come near a point.
 * Spheres fall into size classes by powers of two; each class has a hash grid with cells twice as
 * large as its largest sphere, so a sphere lands in at most eight cells.
 */
function createSphereSet() {
  const spheres: number[] = [];
  const axes: number[] = [];
  const levels: number[] = [];
  const roots: number[] = [];
  const ghosts: boolean[] = [];
  let solids = 0;
  const classes = new Map<number, { cell: number; cells: Map<number, number[]>; members: number[] }>();
  let stamps = new Uint32Array(1024);
  let stamp = 0;
  // Cells within a thousand cells of the origin on each axis get distinct keys.
  const key = (i: number, j: number, k: number) => ((i + 1024) * 2048 + (j + 1024)) * 2048 + (k + 1024);

  return {
    /** Center x, y, z and radius of every sphere, four numbers each. */
    data: spheres as readonly number[],
    count: () => levels.length,
    /** How many spheres are not ghosts. */
    solid: () => solids,
    /** Whether sphere `i` is a ghost: a left-out puff that only holds its place. */
    ghost: (i: number) => ghosts[i],
    radius: (i: number) => spheres[i * 4 + 3],
    level: (i: number) => levels[i],
    /** Radius of the tower sphere `i` stands on or belongs to. */
    root: (i: number) => roots[i],
    sphere: (i: number) => [spheres[i * 4], spheres[i * 4 + 1], spheres[i * 4 + 2], spheres[i * 4 + 3]] as const,
    axis: (i: number) => [axes[i * 4], axes[i * 4 + 1], axes[i * 4 + 2], axes[i * 4 + 3]] as const,

    /** Whether the point lies inside sphere `i`, flattened as its axis says. */
    contains(i: number, point: Vec3) {
      return ellipsoidDepth(spheres, axes, i * 4, point[0], point[1], point[2]) > 0;
    },

    /**
     * Adds a sphere of the tower of radius `root`, round unless `axis` flattens it (see
     * `CloudShape.axes`), and returns its index.
     */
    add(
      x: number,
      y: number,
      z: number,
      r: number,
      level: number,
      root: number,
      axis: readonly number[] = [0, 1, 0, 1],
      ghost = false
    ) {
      const index = levels.length;
      spheres.push(x, y, z, r);
      axes.push(...axis);
      levels.push(level);
      roots.push(root);
      ghosts.push(ghost);
      solids += ghost ? 0 : 1;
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
      if (stamps.length < levels.length) {
        stamps = new Uint32Array(levels.length * 2);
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

    /** The spheres and their axes, four floats each, and their levels, the largest first; no ghosts. */
    sorted() {
      const order = Array.from({ length: levels.length }, (_, i) => i)
        .filter((i) => !ghosts[i])
        .sort((p, q) => spheres[q * 4 + 3] - spheres[p * 4 + 3]);
      const result = {
        spheres: new Float32Array(order.length * 4),
        axes: new Float32Array(order.length * 4),
        levels: new Uint8Array(order.length)
      };
      order.forEach((sphere, i) => {
        result.spheres.set(spheres.slice(sphere * 4, sphere * 4 + 4), i * 4);
        result.axes.set(axes.slice(sphere * 4, sphere * 4 + 4), i * 4);
        result.levels[i] = levels[sphere];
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
 * How far the local point lies inside the cloud body, in meters: inside its deepest sphere and
 * above the base; negative outside. Inside a stretched shape the depth is in the generated meters.
 * The bake's soft surface and the render's noise thin the surface a little, so it is a little
 * generous there.
 */
export function cloudDepth(shape: CloudShape, point: Vec3) {
  const { spheres, axes } = shape;
  const [x, y, z] = mulMat3Vec(shape.unstretch, point);
  let deepest = -Infinity;
  for (let i = 0; i < spheres.length; i += 4) {
    deepest = Math.max(deepest, ellipsoidDepth(spheres, axes, i, x, y, z));
  }

  return Math.min(deepest, point[1] - shape.baseY);
}

/**
 * About how far point `(x, y, z)` lies inside the ellipsoid at float `at` of `spheres` and `axes`
 * (see `CloudShape.axes`), in meters; negative outside. Exact along the axes, close elsewhere
 * (Quilez's bound); the bake uses the same estimate.
 */
export function ellipsoidDepth(
  spheres: ArrayLike<number>,
  axes: ArrayLike<number>,
  at: number,
  x: number,
  y: number,
  z: number
) {
  const [qx, qy, qz] = [x - spheres[at], y - spheres[at + 1], z - spheres[at + 2]];
  const r = spheres[at + 3];
  const thickness = r * axes[at + 3];
  const along = qx * axes[at] + qy * axes[at + 1] + qz * axes[at + 2];
  const across = Math.max(0, qx * qx + qy * qy + qz * qz - along * along);
  const k0 = Math.sqrt(across / (r * r) + (along * along) / (thickness * thickness));
  const k1 = Math.sqrt(across / r ** 4 + (along * along) / thickness ** 4);
  return k1 > 0 ? (k0 * (1 - k0)) / k1 : thickness;
}

/** The field's distance at local plane point `(a, b)`, bilinear between cells and zero off the grid. */
export function fieldDistance(field: OutlineField, a: number, b: number) {
  const x = (a - field.origin[0]) / field.cell;
  const y = (b - field.origin[1]) / field.cell;
  const i = Math.floor(x);
  const j = Math.floor(y);
  const at = (column: number, row: number) =>
    column < 0 || row < 0 || column >= field.columns || row >= field.rows
      ? 0
      : field.distances[row * field.columns + column];
  const fx = x - i;
  const fy = y - j;
  const bottom = at(i, j) * (1 - fx) + at(i + 1, j) * fx;
  const top = at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx;
  return bottom * (1 - fy) + top * fy;
}

/**
 * Rasterizes the closed outline and measures every inside cell's distance to it with an exact
 * Euclidean distance transform. An outline that encloses almost no area is measured as a line
 * instead: the field is `thickness` minus the distance to the line. With `base` set, the outline
 * closes straight down from its ends to that height and along it, and the outline below that height
 * plus a small band does not count as an edge, so the distances stay large down to the base.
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
  const pad = widen + cell * 2;
  const columns = Math.ceil((maxA - minA + pad * 2) / cell) + 1;
  const rows = Math.ceil((maxB - minB + pad * 2) / cell) + 1;
  const origin: [number, number] = [minA - pad, minB - pad];
  const distances = new Float32Array(columns * rows);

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
    for (let index = 0; index < distances.length; index++) {
      // A cell next to the edge sits about half a cell from the outline itself.
      distances[index] = inside[index] ? Math.max(0, Math.sqrt(squared[index]) - 0.5) * cell : 0;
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
      distances[index] = Math.max(0, widen - Math.sqrt(squared[index]) * cell);
    }
  }

  let deepest = 0;
  for (const distance of distances) {
    deepest = Math.max(deepest, distance);
  }

  return { columns, rows, cell, origin, distances, deepest };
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
