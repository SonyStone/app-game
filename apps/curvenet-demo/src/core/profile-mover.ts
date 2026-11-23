import { evalCatmullRom } from './catmull-rom';
import { createSymmetricMatrix, type EnvelopeCholesky } from './envelope-cholesky';
import { add, addOuter, cross, dot, length, mulMat3, normalize, rotateAbout, scale, sub, transport, type Vec3 } from './vec3';

/**
 * Binds a curvenet to its mesh in the rest pose and returns a deformer that
 * rebuilds the mesh from posed knots, after de Goes, Sheffler, Fleischer,
 * "Character Articulation through Profile Curves" (SIGGRAPH 2022).
 *
 * Binding classifies every triangle corner (free, on one side of a curve, or in
 * a sector between curves meeting at a knot), computes the rest frames along
 * both sides of every curve and factorizes the cotan Laplacian restricted to
 * the free vertices. Each deform then runs the paper's two solves (Eqs. 4–5)
 * through that one factorization: 9 channels of deformation gradient, then 3
 * of position.
 *
 * @throws Error when some free vertices are not connected to any curve.
 */
export function bindProfileMover(net: CurvenetMesh): ProfileMover {
  const rest = readPositions(net.positions);
  const restKnots = net.knotVertices.map((v) => rest[v]!);
  const normals = vertexNormals(rest, net.triangles);
  const pieces = splitCurves(net, rest);
  const knots = collectKnots(net, pieces, rest, normals);
  const restSamples = pieces.map((piece) => sampleCurve(piece, net, restKnots));
  knots.forEach((knot) => {
    knot.restTangent = entryTangent(knot.entries[0]!, restSamples);
  });
  const restFrames = framesForPose(pieces, knots, restSamples);
  const restOffsets = pieces.map((piece, p) => piece.vertices.map((v, s) => sub(restSamples[p]![s]!, rest[v]!)));
  const pinned = net.pinned ?? [];
  const slots = layoutSlots(rest.length, pieces, knots, pinned);
  const cornerSlot = classifyCorners(net.triangles, rest, normals, pieces, knots, slots, pinned);
  const system = assembleLaplacian(rest, net.triangles, slots.freeIndex);

  return {
    vertexCount: rest.length,
    freeCount: system.freeCount,

    deform(posedKnots, options = { twoSided: true }, pinnedPose) {
      const started = performance.now();
      const samples = pieces.map((piece) => sampleCurve(piece, net, posedKnots));
      const frames = framesForPose(pieces, knots, samples);
      const gradients = frames.map((f, p) => segmentGradients(f, restFrames[p]!));
      const slotValues = constrainedGradients(pieces, knots, slots, gradients, options.twoSided);
      writePinned(slotValues, slots, pinned, pinnedPose?.gradients);
      const freeGradients = interpolateGradients(system, net.triangles, cornerSlot, slots.freeIndex, slotValues);
      const fixed = constrainedPositions(pieces, slots, samples, restOffsets, slotValues, rest.length);
      pinned.forEach((v, i) => fixed.set(pinnedPose ? pinnedPose.positions.subarray(i * 3, i * 3 + 3) : rest[v]!, v * 3));
      const positions = reconstructPositions(system, rest, net.triangles, cornerSlot, slots.freeIndex, slotValues, freeGradients, fixed);
      return { positions, milliseconds: performance.now() - started };
    }
  };
}

/** A closed triangle mesh with a net of curves running along its edges. */
export type CurvenetMesh = {
  /** Rest vertex positions, xyz per vertex. */
  positions: Float64Array;
  /** Counter-clockwise (outward) triangles, three vertex indices each. */
  triangles: Uint32Array;
  /** Mesh vertex of each knot. */
  knotVertices: number[];
  /** Curves of the curvenet, each through a run of knots. Curves meet only at knots. */
  curves: CurveDef[];
  /**
   * Vertices placed directly, not by the curves, such as a head or hands left
   * to skinning. The solve treats them like curve samples: their positions and
   * gradients are boundary values the free surface blends into.
   */
  pinned?: number[];
};

/**
 * One curve of the curvenet: a Catmull-Rom spline through `knots`, sampled at
 * the mesh vertices it passes over. The first vertex is the first knot's
 * vertex; a closed curve does not repeat it at the end.
 */
export type CurveDef = {
  closed: boolean;
  knots: number[];
  vertices: number[];
};

/** A curvenet deformer bound to one mesh. */
export type ProfileMover = {
  vertexCount: number;
  /** Vertices off the curvenet, solved for on every deform. */
  freeCount: number;
  /**
   * Rebuilds the mesh for posed knot positions, given in the order of
   * `CurvenetMesh.knotVertices`.
   *
   * @param options.twoSided When false, both sides of a curve get their
   *   average deformation gradient, which shows why the paper keeps them apart
   *   (its Fig. 11). Defaults to true.
   * @returns New vertex positions (xyz per vertex) and the solve time.
   */
  deform(
    posedKnots: readonly Vec3[],
    options?: { twoSided: boolean },
    pinnedPose?: PinnedPose
  ): { positions: Float64Array; milliseconds: number };
};

/**
 * Where the pinned vertices go and how the surface turns there, in the order
 * of `CurvenetMesh.pinned`. Without it they stay at rest.
 */
export type PinnedPose = {
  /** xyz per pinned vertex. */
  positions: Float64Array;
  /** Row-major 3×3 deformation gradient per pinned vertex, usually the rotation of its bones. */
  gradients: Float64Array;
};

/** A run of a curve between two consecutive knots, sampled at mesh vertices. */
type Piece = {
  curve: number;
  startKnot: number;
  endKnot: number;
  /** Index of this run among the runs sorted around its start and end knots. */
  startEntry: number;
  endEntry: number;
  vertices: number[];
  /** Spline parameter of each vertex, found on the rest spline. */
  params: number[];
};

function splitCurves(net: CurvenetMesh, rest: Vec3[]): Piece[] {
  const knotByVertex = new Map(net.knotVertices.map((v, k) => [v, k]));
  const pieces: Piece[] = [];

  net.curves.forEach((curve, c) => {
    const vertices = curve.closed ? [...curve.vertices, curve.vertices[0]!] : curve.vertices;
    let run: number[] = [vertices[0]!];
    let span = 0;

    for (let i = 1; i < vertices.length; i++) {
      const v = vertices[i]!;
      run.push(v);

      if (!knotByVertex.has(v)) {
        continue;
      }

      pieces.push({
        curve: c,
        startKnot: curve.knots[span]!,
        endKnot: curve.knots[(span + 1) % curve.knots.length]!,
        startEntry: -1,
        endEntry: -1,
        vertices: run,
        params: arcLengthParams(run, rest, span)
      });
      run = [v];
      span++;
    }
  });

  return pieces;
}

/**
 * Spline parameters of a run's vertices, spread over [span, span + 1] by arc
 * length along the run. Unlike the closest point on the spline, this stays
 * strictly increasing when an edge path wanders away from the spline and
 * back, so no two samples collapse onto one point.
 */
function arcLengthParams(run: number[], rest: Vec3[], span: number) {
  const arc = [0];

  for (let s = 1; s < run.length; s++) {
    arc.push(arc[s - 1]! + length(sub(rest[run[s]!]!, rest[run[s - 1]!]!)));
  }

  const total = arc[arc.length - 1]!;
  return arc.map((a, s) => (s === run.length - 1 ? span + 1 : span + a / total));
}

function sampleCurve(piece: Piece, net: CurvenetMesh, knotPositions: readonly Vec3[]): Vec3[] {
  const curve = net.curves[piece.curve]!;
  const knots = curve.knots.map((k) => knotPositions[k]!);
  return piece.params.map((t) => evalCatmullRom(knots, curve.closed, t));
}

/** A run leaving a knot: forward when the piece starts there, backward when it ends there. */
type KnotEntry = { piece: number; forward: boolean };

type KnotData = {
  vertex: number;
  /** Runs leaving the knot, sorted counter-clockwise around the rest normal. */
  entries: KnotEntry[];
  /** Rest angle of each entry around the normal, measured from entry 0. */
  angles: number[];
  /** Rest direction of entry 0, the reference for `angles`. */
  reference: Vec3;
  /** Per corner (between entry i and i + 1), whether it spans more than a half turn at rest. */
  reflex: boolean[];
  /** Per corner, whether its runs leave nearly opposite each other at rest. */
  straight: boolean[];
  /** Rest direction of entry 0 along its spline, for carrying the rest normal where the curves give none. */
  restTangent: Vec3;
  normal: Vec3;
};

function collectKnots(net: CurvenetMesh, pieces: Piece[], rest: Vec3[], normals: Vec3[]): KnotData[] {
  const knots = net.knotVertices.map((vertex, k) => {
    const normal = normals[vertex]!;
    const entries: KnotEntry[] = [];

    pieces.forEach((piece, p) => {
      if (piece.startKnot === k) {
        entries.push({ piece: p, forward: true });
      }

      if (piece.endKnot === k) {
        entries.push({ piece: p, forward: false });
      }
    });

    const directions = entries.map((e) => sub(rest[neighbourAlong(pieces[e.piece]!, e.forward)]!, rest[vertex]!));
    const reference = directions[0]!;
    const raw = directions.map((d) => tangentAngle(reference, d, normal));
    const order = raw.map((_, i) => i).sort((a, b) => raw[a]! - raw[b]!);
    const angles = order.map((i) => raw[i]!);
    const gaps = angles.map((a, i) => (i + 1 < angles.length ? angles[i + 1]! - a : Math.PI * 2 - a + angles[0]!));
    const reflex = gaps.map((g) => g > Math.PI);
    const straight = gaps.map((g) => angles.length > 2 && Math.abs(g - Math.PI) < STRAIGHT_CORNER);
    return { vertex, entries: order.map((i) => entries[i]!), angles, reference, normal, reflex, straight, restTangent: reference };
  });

  knots.forEach((knot) =>
    knot.entries.forEach((e, i) => {
      const piece = pieces[e.piece]!;

      if (e.forward) {
        piece.startEntry = i;
      } else {
        piece.endEntry = i;
      }
    })
  );

  return knots;
}

/** How far from a half turn a corner may be and still count as straight, in radians. */
const STRAIGHT_CORNER = (35 * Math.PI) / 180;

function neighbourAlong(piece: Piece, forward: boolean) {
  return forward ? piece.vertices[1]! : piece.vertices[piece.vertices.length - 2]!;
}

function tangentAngle(reference: Vec3, direction: Vec3, normal: Vec3) {
  const angle = Math.atan2(dot(cross(reference, direction), normal), dot(reference, direction));
  return angle < 0 ? angle + Math.PI * 2 : angle;
}

/** Orthonormal frame with axis scales on one side of one segment (paper §3). */
type SideFrame = { t: Vec3; b: Vec3; n: Vec3; l: number; w: number; h: number };

/** Frames along a piece: index 0 is its left (+) side, index 1 its right (−) side. */
type PieceFrames = [SideFrame[], SideFrame[]];

/** Normal and width on both sides of one run where it leaves a knot. */
type EntryCorner = { nPlus: Vec3; nMinus: Vec3; wPlus: number; wMinus: number };

function entryStep(e: KnotEntry, samples: Vec3[][]) {
  const q = samples[e.piece]!;
  return e.forward ? sub(q[1]!, q[0]!) : sub(q[q.length - 2]!, q[q.length - 1]!);
}

function entryTangent(e: KnotEntry, samples: Vec3[][]) {
  return normalize(entryStep(e, samples));
}

function framesForPose(pieces: Piece[], knots: KnotData[], samples: Vec3[][]): PieceFrames[] {
  const corners = knots.map((knot) => knotCorners(knot, samples));
  return pieces.map((piece, p) => {
    const start = corners[piece.startKnot]![piece.startEntry]!;
    const end = corners[piece.endKnot]![piece.endEntry]!;
    return sideFrames(samples[p]!, start, end);
  });
}

/**
 * Normals and widths of every run at a knot, from the corners between
 * consecutive runs: m_i = t_i × t_i+1 normalized; a corner with nearly
 * opposite tangents (a T-junction, or a ring passing straight through) borrows
 * its neighbours, since its cross product then follows the curves' bend rather
 * than the surface, and a corner wider than a half turn is flipped. Left side of run i reads
 * corner i, right side corner i − 1 (paper §3, "Normal & width at
 * intersections").
 */
function knotCorners(knot: KnotData, samples: Vec3[][]): EntryCorner[] {
  const m = knot.entries.length;
  const segments = knot.entries.map((e) => {
    const d = entryStep(e, samples);
    return { t: normalize(d), l: length(d) };
  });
  // Where the curves span no plane (a ring passing straight through, a curve
  // ending), the rest normal turns with the first curve instead.
  const fallback = () => transport(knot.normal, knot.restTangent, segments[0]!.t);
  // A corner wider than a half turn (only possible with fewer than three
  // runs) has its cross product pointing into the surface; flip it.
  const corner = (i: number) => {
    const j = (i + m) % m;
    return scale(cross(segments[j]!.t, segments[(j + 1) % m]!.t), knot.reflex[j] ? -1 : 1);
  };
  const cornerNormal = (i: number): Vec3 => {
    const c = knot.straight[(i + m) % m] || m < 3 ? add(corner(i + 1), corner(i - 1)) : corner(i);
    return length(c) > 1e-6 && !(m < 3 && knot.straight[(i + m) % m]) ? normalize(c) : fallback();
  };

  return segments.map((s, i) => ({
    nPlus: cornerNormal(i),
    nMinus: cornerNormal(i - 1),
    wPlus: s.l + length(corner(i)) * (segments[(i + 1) % m]!.l - s.l),
    wMinus: s.l + length(corner(i - 1)) * (segments[(i - 1 + m) % m]!.l - s.l)
  }));
}

/**
 * Scaled frames along both sides of a piece. The start knot's normal is
 * parallel transported along the piece; the torsion left over against the end
 * knot's normal is blended in by arc length, and so is the width.
 *
 * The piece leaves its end knot backwards, so its left side there is that
 * entry's right side.
 */
function sideFrames(q: Vec3[], start: EntryCorner, end: EntryCorner): PieceFrames {
  const segments = q.length - 1;
  const t: Vec3[] = [];
  const l: number[] = [];

  for (let s = 0; s < segments; s++) {
    const d = sub(q[s + 1]!, q[s]!);
    l.push(length(d));
    t.push(normalize(d));
  }

  const total = l.reduce((sum, x) => sum + x, 0);

  const side = (n1: Vec3, w1: number, nk: Vec3, wk: number): SideFrame[] => {
    const transported: Vec3[] = [n1];

    for (let s = 1; s < segments; s++) {
      transported.push(transport(transported[s - 1]!, t[s - 1]!, t[s]!));
    }

    const last = transported[segments - 1]!;
    const theta = Math.atan2(dot(last, cross(nk, t[segments - 1]!)), dot(last, nk));
    let arc = 0;

    return t.map((ts, s) => {
      const alpha = total > 0 ? arc / total : 0;
      arc += l[s]!;
      const twisted = rotateAbout(transported[s]!, ts, alpha * theta);
      const n = normalize(sub(twisted, scale(ts, dot(twisted, ts))));
      const w = (1 - alpha) * w1 + alpha * wk;
      return { t: ts, n, b: cross(n, ts), l: l[s]!, w, h: Math.sqrt(l[s]! * w) };
    });
  };

  return [side(start.nPlus, start.wPlus, end.nMinus, end.wMinus), side(start.nMinus, start.wMinus, end.nPlus, end.wPlus)];
}

/** Deformation gradient of each segment side, F = (B S)(B̆ S̆)⁻¹ (paper Eq. 1). */
function segmentGradients(posed: PieceFrames, rest: PieceFrames): [Float64Array[], Float64Array[]] {
  const side = (i: 0 | 1) =>
    posed[i].map((f, s) => {
      const r = rest[i][s]!;
      const out = new Float64Array(9);
      addOuter(out, f.t, r.t, f.l / r.l);
      addOuter(out, f.b, r.b, f.w / r.w);
      addOuter(out, f.n, r.n, f.h / r.h);
      return out;
    });
  return [side(0), side(1)];
}

/**
 * Where each constrained value lives: one slot per sector of every knot and
 * two slots (left, right) per interior curve sample. Free vertices get
 * consecutive unknown indices in vertex order, which keeps the Laplacian
 * banded for row-by-row meshes.
 */
function layoutSlots(vertexCount: number, pieces: Piece[], knots: KnotData[], pinned: number[]) {
  const freeIndex = new Int32Array(vertexCount).fill(0);
  const knotSlot: number[] = [];
  const sampleSlot: number[][] = [];
  let count = 0;

  for (const knot of knots) {
    knotSlot.push(count);
    count += knot.entries.length;
    freeIndex[knot.vertex] = -1;
  }

  for (const piece of pieces) {
    const slotsOfPiece: number[] = [];

    for (let s = 1; s < piece.vertices.length - 1; s++) {
      slotsOfPiece.push(count);
      count += 2;
      freeIndex[piece.vertices[s]!] = -1;
    }

    sampleSlot.push(slotsOfPiece);
  }

  const pinnedSlot = count;
  count += pinned.length;

  for (const v of pinned) {
    freeIndex[v] = -1;
  }

  let free = 0;

  for (let v = 0; v < vertexCount; v++) {
    if (freeIndex[v] !== -1) {
      freeIndex[v] = free++;
    }
  }

  return { freeIndex, knotSlot, sampleSlot, pinnedSlot, count, freeCount: free };
}

type Slots = ReturnType<typeof layoutSlots>;

/**
 * For every triangle corner on the curvenet, the slot whose value that corner
 * reads: the side of the curve the triangle lies on, or the sector between the
 * runs at a knot. Free corners get −1. This replaces the paper's cut-mesh:
 * values may jump across a curve while staying smooth elsewhere.
 */
function classifyCorners(
  triangles: Uint32Array,
  rest: Vec3[],
  normals: Vec3[],
  pieces: Piece[],
  knots: KnotData[],
  slots: Slots,
  pinned: number[]
): Int32Array {
  const onCurve = new Map<number, (centroid: Vec3) => number>();

  pinned.forEach((v, i) => onCurve.set(v, () => slots.pinnedSlot + i));

  knots.forEach((knot, k) => {
    onCurve.set(knot.vertex, (centroid) => {
      const angle = tangentAngle(knot.reference, sub(centroid, rest[knot.vertex]!), knot.normal);
      let sector = knot.angles.length - 1;

      while (sector > 0 && knot.angles[sector]! > angle) {
        sector--;
      }

      return slots.knotSlot[k]! + sector;
    });
  });

  pieces.forEach((piece, p) => {
    for (let s = 1; s < piece.vertices.length - 1; s++) {
      const v = piece.vertices[s]!;
      const along = sub(rest[piece.vertices[s + 1]!]!, rest[piece.vertices[s - 1]!]!);
      const left = cross(normals[v]!, along);
      const slot = slots.sampleSlot[p]![s - 1]!;
      onCurve.set(v, (centroid) => slot + (dot(sub(centroid, rest[v]!), left) > 0 ? 0 : 1));
    }
  });

  const cornerSlot = new Int32Array(triangles.length).fill(-1);

  for (let t = 0; t < triangles.length; t += 3) {
    const centroid = scale(add(add(rest[triangles[t]!]!, rest[triangles[t + 1]!]!), rest[triangles[t + 2]!]!), 1 / 3);

    for (let c = 0; c < 3; c++) {
      const classify = onCurve.get(triangles[t + c]!);

      if (classify) {
        cornerSlot[t + c] = classify(centroid);
      }
    }
  }

  return cornerSlot;
}

function writePinned(values: Float64Array, slots: Slots, pinned: number[], gradients: Float64Array | undefined) {
  pinned.forEach((_, i) => {
    const at = (slots.pinnedSlot + i) * 9;

    if (gradients) {
      values.set(gradients.subarray(i * 9, i * 9 + 9), at);
    } else {
      values.set(IDENTITY, at);
    }
  });
}

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/**
 * Cotan Laplacian over the free vertices, factorized once. Edge weights are
 * ½·cot of the opposite angle per triangle, kept for the right-hand sides.
 */
function assembleLaplacian(rest: Vec3[], triangles: Uint32Array, freeIndex: Int32Array) {
  const freeCount = freeIndex.reduce((n, i) => (i >= 0 ? n + 1 : n), 0);
  const matrix = createSymmetricMatrix(freeCount);
  const weights = new Float64Array(triangles.length);

  for (let t = 0; t < triangles.length; t += 3) {
    for (let c = 0; c < 3; c++) {
      const o = rest[triangles[t + c]!]!;
      const i = triangles[t + ((c + 1) % 3)]!;
      const j = triangles[t + ((c + 2) % 3)]!;
      const u = sub(rest[i]!, o);
      const v = sub(rest[j]!, o);
      const w = (0.5 * dot(u, v)) / Math.max(length(cross(u, v)), 1e-12);
      weights[t + c] = w;
      const fi = freeIndex[i]!;
      const fj = freeIndex[j]!;

      if (fi >= 0) {
        matrix.add(fi, fi, w);
      }

      if (fj >= 0) {
        matrix.add(fj, fj, w);
      }

      if (fi >= 0 && fj >= 0) {
        matrix.add(fi, fj, -w);
      }
    }
  }

  return { freeCount, weights, factor: matrix.factorize() };
}

type LaplacianSystem = ReturnType<typeof assembleLaplacian> & { factor: EnvelopeCholesky };

/**
 * Values of every slot: a sector at a knot averages the left side of one run
 * with the right side of the next; an interior sample averages its two
 * neighbouring segments, per side.
 */
function constrainedGradients(
  pieces: Piece[],
  knots: KnotData[],
  slots: Slots,
  gradients: [Float64Array[], Float64Array[]][],
  twoSided: boolean
): Float64Array {
  const values = new Float64Array(slots.count * 9);
  const last = (p: number) => pieces[p]!.vertices.length - 2;
  const leftOf = (e: KnotEntry) => (e.forward ? gradients[e.piece]![0][0]! : gradients[e.piece]![1][last(e.piece)]!);
  const rightOf = (e: KnotEntry) => (e.forward ? gradients[e.piece]![1][0]! : gradients[e.piece]![0][last(e.piece)]!);

  knots.forEach((knot, k) => {
    const m = knot.entries.length;
    const base = slots.knotSlot[k]!;

    for (let i = 0; i < m; i++) {
      averageInto(values, base + i, [leftOf(knot.entries[i]!), rightOf(knot.entries[(i + 1) % m]!)]);
    }

    if (!twoSided) {
      flattenSlots(values, base, m);
    }
  });

  pieces.forEach((piece, p) => {
    const [plus, minus] = gradients[p]!;

    for (let s = 1; s < piece.vertices.length - 1; s++) {
      const slot = slots.sampleSlot[p]![s - 1]!;
      averageInto(values, slot, [plus[s - 1]!, plus[s]!]);
      averageInto(values, slot + 1, [minus[s - 1]!, minus[s]!]);

      if (!twoSided) {
        flattenSlots(values, slot, 2);
      }
    }
  });

  return values;
}

function averageInto(values: Float64Array, slot: number, matrices: Float64Array[]) {
  for (let i = 0; i < 9; i++) {
    let sum = 0;

    for (const m of matrices) {
      sum += m[i]!;
    }

    values[slot * 9 + i] = sum / matrices.length;
  }
}

function flattenSlots(values: Float64Array, first: number, count: number) {
  const mean = Array.from({ length: count }, (_, j) => values.subarray((first + j) * 9, (first + j + 1) * 9));
  averageInto(values, first, mean);

  for (let j = 1; j < count; j++) {
    values.copyWithin((first + j) * 9, first * 9, first * 9 + 9);
  }
}

/**
 * Harmonic interpolation of the 9 entries of F from the curve slots to the
 * free vertices (paper Eq. 4).
 */
function interpolateGradients(
  system: LaplacianSystem,
  triangles: Uint32Array,
  cornerSlot: Int32Array,
  freeIndex: Int32Array,
  slotValues: Float64Array
): Float64Array {
  const rhs = Array.from({ length: 9 }, () => new Float64Array(system.freeCount));

  forEachEdge(triangles, system.weights, (t, ci, cj, w) => {
    for (const [a, b] of [
      [ci, cj],
      [cj, ci]
    ] as const) {
      const fa = freeIndex[triangles[t + a]!]!;
      const slot = cornerSlot[t + b]!;

      if (fa >= 0 && slot >= 0) {
        for (let k = 0; k < 9; k++) {
          rhs[k]![fa]! += w * slotValues[slot * 9 + k]!;
        }
      }
    }
  });

  const out = new Float64Array(system.freeCount * 9);

  rhs.forEach((channel, k) => {
    system.factor.solveInPlace(channel);

    for (let i = 0; i < system.freeCount; i++) {
      out[i * 9 + k] = channel[i]!;
    }
  });

  return out;
}

/**
 * Positions the curve vertices must take: each sample keeps its rest offset
 * from the spline, carried by the local deformation, p = q − F(q̆ − p̆).
 */
function constrainedPositions(
  pieces: Piece[],
  slots: Slots,
  samples: Vec3[][],
  restOffsets: Vec3[][],
  slotValues: Float64Array,
  vertexCount: number
): Float64Array {
  const fixed = new Float64Array(vertexCount * 3);

  pieces.forEach((piece, p) => {
    piece.vertices.forEach((v, s) => {
      let position = samples[p]![s]!;

      if (s > 0 && s < piece.vertices.length - 1) {
        const slot = slots.sampleSlot[p]![s - 1]!;
        const offset = restOffsets[p]![s]!;
        const left = mulMat3(slotValues, offset, slot * 9);
        const right = mulMat3(slotValues, offset, (slot + 1) * 9);
        position = sub(position, scale(add(left, right), 0.5));
      }

      fixed.set(position, v * 3);
    });
  });

  return fixed;
}

/**
 * Poisson reconstruction: free vertices whose edges best match the rest edges
 * mapped by each triangle's deformation gradient, with curve vertices pinned
 * (paper Eq. 5).
 */
function reconstructPositions(
  system: LaplacianSystem,
  rest: Vec3[],
  triangles: Uint32Array,
  cornerSlot: Int32Array,
  freeIndex: Int32Array,
  slotValues: Float64Array,
  freeGradients: Float64Array,
  fixed: Float64Array
): Float64Array {
  const rhs = Array.from({ length: 3 }, () => new Float64Array(system.freeCount));
  const triangleGradient = new Float64Array(9);

  for (let t = 0; t < triangles.length; t += 3) {
    triangleGradient.fill(0);

    for (let c = 0; c < 3; c++) {
      const slot = cornerSlot[t + c]!;
      const source = slot >= 0 ? slotValues : freeGradients;
      const offset = slot >= 0 ? slot * 9 : freeIndex[triangles[t + c]!]! * 9;

      for (let k = 0; k < 9; k++) {
        triangleGradient[k]! += source[offset + k]! / 3;
      }
    }

    for (let c = 0; c < 3; c++) {
      const w = system.weights[t + c]!;
      const i = triangles[t + ((c + 1) % 3)]!;
      const j = triangles[t + ((c + 2) % 3)]!;
      const g = mulMat3(triangleGradient, sub(rest[i]!, rest[j]!));

      for (const [a, b, sign] of [
        [i, j, 1],
        [j, i, -1]
      ] as const) {
        const fa = freeIndex[a]!;

        if (fa < 0) {
          continue;
        }

        const fb = freeIndex[b]!;

        for (let k = 0; k < 3; k++) {
          rhs[k]![fa]! += w * sign * g[k]! + (fb < 0 ? w * fixed[b * 3 + k]! : 0);
        }
      }
    }
  }

  rhs.forEach((channel) => system.factor.solveInPlace(channel));
  const out = new Float64Array(rest.length * 3);

  for (let v = 0; v < rest.length; v++) {
    const f = freeIndex[v]!;

    for (let k = 0; k < 3; k++) {
      out[v * 3 + k] = f >= 0 ? rhs[k]![f]! : fixed[v * 3 + k]!;
    }
  }

  return out;
}

function forEachEdge(triangles: Uint32Array, weights: Float64Array, visit: (t: number, ci: number, cj: number, w: number) => void) {
  for (let t = 0; t < triangles.length; t += 3) {
    for (let c = 0; c < 3; c++) {
      visit(t, (c + 1) % 3, (c + 2) % 3, weights[t + c]!);
    }
  }
}

function readPositions(flat: Float64Array): Vec3[] {
  const out: Vec3[] = [];

  for (let i = 0; i < flat.length; i += 3) {
    out.push([flat[i]!, flat[i + 1]!, flat[i + 2]!]);
  }

  return out;
}

function vertexNormals(positions: Vec3[], triangles: Uint32Array): Vec3[] {
  const normals: Vec3[] = positions.map(() => [0, 0, 0]);

  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [triangles[i]!, triangles[i + 1]!, triangles[i + 2]!];
    const n = cross(sub(positions[b]!, positions[a]!), sub(positions[c]!, positions[a]!));

    for (const v of [a, b, c]) {
      normals[v] = add(normals[v]!, n);
    }
  }

  return normals.map(normalize);
}
