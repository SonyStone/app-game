/**
 * A capsule-shaped limb with ridged skin and the curvenet drawn over it: rings
 * around the limb and meridians from pole to pole.
 *
 * The curves follow mesh rows and columns, so every curve sample is a mesh
 * vertex. That replaces the paper's cut-cell binding (§4.1) — which lets curves
 * cross faces anywhere — with the special case where curves run along edges,
 * while keeping its two-sided constraints: each triangle corner on a curve
 * reads the value of its own side.
 */
export function createLimb(options: Partial<LimbOptions> = {}): Limb {
  const o = { ...defaultLimbOptions, ...options };
  const { radius: a, halfLength: h, columns: m, rows } = o;
  const profileLength = Math.PI * a + 2 * h;
  const vertexCount = 2 + (rows - 1) * m;
  const positions = new Float64Array(vertexCount * 3);
  const ringVertex = (k: number, j: number) => 1 + (k - 1) * m + (((j % m) + m) % m);
  const bottomPole = 0;
  const topPole = vertexCount - 1;

  positions.set([0, -h - a, 0], bottomPole * 3);
  positions.set([0, h + a, 0], topPole * 3);

  for (let k = 1; k < rows; k++) {
    const { rho, y, capFade } = profileAt((k / rows) * profileLength, a, h);

    for (let j = 0; j < m; j++) {
      const theta = (j / m) * Math.PI * 2;
      const r = rho * (1 + o.ridgeDepth * capFade * ridge(theta, y));
      positions.set([r * Math.cos(theta), y, -r * Math.sin(theta)], ringVertex(k, j) * 3);
    }
  }

  const triangles: number[] = [];

  for (let j = 0; j < m; j++) {
    triangles.push(bottomPole, ringVertex(1, j + 1), ringVertex(1, j));
    triangles.push(topPole, ringVertex(rows - 1, j), ringVertex(rows - 1, j + 1));
  }

  for (let k = 1; k < rows - 1; k++) {
    for (let j = 0; j < m; j++) {
      const a0 = ringVertex(k, j);
      const a1 = ringVertex(k, j + 1);
      const b0 = ringVertex(k + 1, j);
      const b1 = ringVertex(k + 1, j + 1);
      triangles.push(a0, a1, b1, a0, b1, b0);
    }
  }

  const ringRows = o.ringHeights.map((y) => Math.round(((Math.PI * a) / 2 + y + h) / profileLength * rows));
  const meridianColumns = Array.from({ length: o.meridians }, (_, i) => (i * m) / o.meridians);
  const knotVertices = [bottomPole, topPole];
  const knotOf = new Map<string, number>();

  ringRows.forEach((k, r) => {
    meridianColumns.forEach((j, mi) => {
      knotOf.set(`${r}:${mi}`, knotVertices.length);
      knotVertices.push(ringVertex(k, j));
    });
  });

  const curves: CurveDef[] = [];

  ringRows.forEach((k, r) => {
    curves.push({
      closed: true,
      knots: meridianColumns.map((_, mi) => knotOf.get(`${r}:${mi}`)!),
      vertices: Array.from({ length: m }, (_, j) => ringVertex(k, j))
    });
  });

  meridianColumns.forEach((j, mi) => {
    const vertices = [bottomPole];

    for (let k = 1; k < rows; k++) {
      vertices.push(ringVertex(k, j));
    }

    vertices.push(topPole);
    curves.push({
      closed: false,
      knots: [0, ...ringRows.map((_, r) => knotOf.get(`${r}:${mi}`)!), 1],
      vertices
    });
  });

  return {
    positions,
    triangles: Uint32Array.from(triangles),
    knotVertices,
    curves,
    elbowHeight: 0,
    ringOfKnot: (knot) => (knot < 2 ? -1 : Math.floor((knot - 2) / o.meridians)),
    ringHeights: o.ringHeights
  };
}

/** Shape and resolution of the limb and its curvenet. */
export type LimbOptions = {
  /** Radius of the tube and its round caps. */
  radius: number;
  /** Half the length of the straight part; the elbow sits at its middle, y = 0. */
  halfLength: number;
  /** Vertices around each row. Must be a multiple of `meridians`. */
  columns: number;
  /** Rows from pole to pole, counting the poles as rows 0 and `rows`. */
  rows: number;
  /** Heights of the ring curves along the straight part. */
  ringHeights: number[];
  /** Number of pole-to-pole curves, evenly spaced around the limb. */
  meridians: number;
  /** Relative height of the spiral ridges that show whether detail survives. */
  ridgeDepth: number;
};

const defaultLimbOptions: LimbOptions = {
  radius: 0.32,
  halfLength: 0.95,
  columns: 64,
  rows: 76,
  ringHeights: [-0.75, -0.38, 0, 0.38, 0.75],
  meridians: 8,
  ridgeDepth: 0.09
};

/** The rest mesh and its curvenet. */
export type Limb = {
  /** Rest vertex positions, xyz per vertex. */
  positions: Float64Array;
  /** Counter-clockwise (outward) triangles, three vertex indices each. */
  triangles: Uint32Array;
  /** Mesh vertex of each knot; knots 0 and 1 are the bottom and top poles. */
  knotVertices: number[];
  /** Curves of the curvenet, each through a run of knots. */
  curves: CurveDef[];
  /** Height of the joint the rig bends around. */
  elbowHeight: number;
  /** Ring index of a knot, or −1 for the poles. */
  ringOfKnot: (knot: number) => number;
  ringHeights: number[];
};

/**
 * One curve of the curvenet: a Catmull-Rom spline through `knots`, sampled at
 * the mesh vertices it passes over. The first vertex is the first knot's vertex.
 */
export type CurveDef = {
  closed: boolean;
  knots: number[];
  vertices: number[];
};

function profileAt(s: number, a: number, h: number) {
  const cap = (Math.PI * a) / 2;

  if (s < cap) {
    const phi = s / a;
    return { rho: a * Math.sin(phi), y: -h - a * Math.cos(phi), capFade: Math.sin(phi) ** 2 };
  }

  if (s > cap + 2 * h) {
    const phi = (s - cap - 2 * h) / a;
    return { rho: a * Math.cos(phi), y: h + a * Math.sin(phi), capFade: Math.cos(phi) ** 2 };
  }

  return { rho: a, y: -h + (s - cap), capFade: 1 };
}

function ridge(theta: number, y: number) {
  return (0.5 + 0.5 * Math.sin(7 * theta + 5 * y)) ** 6 - 0.3;
}
