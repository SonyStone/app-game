import { add, cross, dot, length, scale, sub, type Vec3 } from './vec3';

/** A plane `dot(normal, p) = offset`. */
export type Plane = { normal: Vec3; offset: number };

/**
 * A triangle mesh that curves can be cut into, as the paper's cut-cell mesh
 * (de Goes et al. 2022, §4.1): slicing it with a plane inserts a vertex
 * wherever the plane crosses an edge and splits the triangles there, so the
 * slice becomes a polyline of mesh edges. Adjacent triangles outside `inRegion`
 * that share a split edge are also subdivided so the mesh stays conformal with
 * no T-junctions. Vertices keep their indices; new ones are appended, carrying
 * values interpolated along their edge (such as skinning weights). Curves
 * already cut in are kept up to date when a later cut splits one of their
 * edges, so where two cuts cross they share a vertex.
 *
 * @param interpolate Makes the extra data of a vertex inserted at fraction
 *   `t` from `a` to `b`.
 */
export function createCutMesh(positions: ArrayLike<number>, triangles: ArrayLike<number>, interpolate: (a: number, b: number, t: number) => void) {
  const p: number[] = Array.from(positions);
  const tris: number[] = Array.from(triangles);
  const curves: { vertices: number[]; closed: boolean }[] = [];
  const at = (v: number): Vec3 => [p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!];
  const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

  /** Keeps every stored curve whole when its edge a–b gains vertex x. */
  const patchCurves = (a: number, b: number, x: number) => {
    for (const curve of curves) {
      const vs = curve.vertices;
      const n = vs.length;

      for (let i = 0; i < (curve.closed ? n : n - 1); i++) {
        const u = vs[i]!;
        const w = vs[(i + 1) % n]!;

        if ((u === a && w === b) || (u === b && w === a)) {
          vs.splice(i + 1, 0, x);
          break;
        }
      }
    }
  };

  return {
    positions: p,
    triangles: tris,
    at,
    get vertexCount() {
      return p.length / 3;
    },

    /**
     * Slices the triangles `inRegion` accepts by `plane` and returns the
     * slice's segments as an adjacency map over its vertices. Vertices within
     * `snap` of the plane count as on it, which avoids sliver triangles.
     */
    cut(plane: Plane, inRegion: (triangle: number[]) => boolean, snap: number) {
      const distance = (v: number) => dot(plane.normal, at(v)) - plane.offset;
      const side = (v: number) => {
        const d = distance(v);
        return Math.abs(d) < snap ? 0 : Math.sign(d);
      };
      const crossing = new Map<string, number>();
      const split = (a: number, b: number) => {
        const k = key(a, b);
        let x = crossing.get(k);

        if (x === undefined) {
          const da = distance(a);
          const t = da / (da - distance(b));
          x = p.length / 3;
          p.push(...add(at(a), scale(sub(at(b), at(a)), t)));
          interpolate(a, b, t);
          crossing.set(k, x);
          patchCurves(a, b, x);
        }

        return x;
      };
      const segments = new Map<number, Set<number>>();
      const link = (a: number, b: number) => {
        if (!segments.has(a)) segments.set(a, new Set());
        if (!segments.has(b)) segments.set(b, new Set());
        segments.get(a)!.add(b);
        segments.get(b)!.add(a);
      };
      const count = tris.length / 3;

      for (let t = 0; t < count; t++) {
        const tri = [tris[t * 3]!, tris[t * 3 + 1]!, tris[t * 3 + 2]!];

        if (!inRegion(tri)) {
          continue;
        }

        const s = tri.map(side);

        // An edge lying in the plane is part of the slice.
        for (let i = 0; i < 3; i++) {
          if (s[i] === 0 && s[(i + 1) % 3] === 0) {
            link(tri[i]!, tri[(i + 1) % 3]!);
          }
        }

        if (!s.includes(1) || !s.includes(-1)) {
          continue;
        }

        const zero = s.indexOf(0);

        if (zero >= 0) {
          // One corner on the plane, the other two either side: split in two.
          const [z, a, b] = [tri[zero]!, tri[(zero + 1) % 3]!, tri[(zero + 2) % 3]!];
          const x = split(a, b);
          tris.splice(t * 3, 3, z, a, x);
          tris.push(z, x, b);
          link(z, x);
        } else {
          // One corner alone on its side: split in three.
          const lone = [0, 1, 2].find((i) => s[i] !== s[(i + 1) % 3] && s[i] !== s[(i + 2) % 3])!;
          const [l, a, b] = [tri[lone]!, tri[(lone + 1) % 3]!, tri[(lone + 2) % 3]!];
          const x = split(l, a);
          const y = split(l, b);
          tris.splice(t * 3, 3, l, x, y);
          tris.push(x, a, b, x, b, y);
          link(x, y);
        }
      }

      // Close any T-junctions on triangles outside `inRegion` whose edge was split.
      if (crossing.size > 0) {
        const afterCut = tris.length / 3;

        for (let t = 0; t < afterCut; t++) {
          const a = tris[t * 3]!;
          const b = tris[t * 3 + 1]!;
          const c = tris[t * 3 + 2]!;
          const mab = crossing.get(key(a, b));
          const mbc = crossing.get(key(b, c));
          const mca = crossing.get(key(c, a));
          const splits = (mab !== undefined ? 1 : 0) + (mbc !== undefined ? 1 : 0) + (mca !== undefined ? 1 : 0);

          if (splits === 0) {
            continue;
          }

          if (splits === 1) {
            const [v0, v1, v2, m] = mab !== undefined ? [c, a, b, mab] : mbc !== undefined ? [a, b, c, mbc] : [b, c, a, mca!];
            tris.splice(t * 3, 3, v0, v1, m);
            tris.push(v0, m, v2);
          } else if (splits === 2) {
            const [lone, u, v, mu, mv] =
              mab !== undefined && mca !== undefined
                ? [a, b, c, mab, mca]
                : mab !== undefined && mbc !== undefined
                  ? [b, c, a, mbc, mab]
                  : [c, a, b, mca!, mbc!];
            tris.splice(t * 3, 3, lone, mu, mv);
            tris.push(mu, u, v, mu, v, mv);
          } else {
            tris.splice(t * 3, 3, a, mab!, mca!);
            tris.push(mab!, b, mbc!, mbc!, c, mca!, mab!, mbc!, mca!);
          }
        }
      }

      return segments;
    },

    /**
     * Walks a slice from `start` along its segments until it closes or ends.
     * Where the slice branches (it touched itself), the straightest way on is
     * taken.
     */
    trace(segments: Map<number, Set<number>>, start: number) {
      const seen = new Set([start]);
      const walk = (first: number) => {
        const path = [start, first];
        seen.add(first);

        for (;;) {
          const v = path[path.length - 1]!;
          const from = sub(at(v), at(path[path.length - 2]!));
          const options = [...(segments.get(v) ?? [])].filter((u) => u !== path[path.length - 2]);

          if (options.includes(start) && path.length > 2) {
            return { path, closed: true };
          }

          const next = options
            .filter((u) => !seen.has(u))
            .sort((x, y) => dot(sub(at(y), at(v)), from) / length(sub(at(y), at(v))) - dot(sub(at(x), at(v)), from) / length(sub(at(x), at(v))))[0];

          if (next === undefined) {
            return { path, closed: false };
          }

          path.push(next);
          seen.add(next);
        }
      };

      const neighbours = [...(segments.get(start) ?? [])];

      if (neighbours.length === 0) {
        return { vertices: [start], closed: false };
      }

      const forward = walk(neighbours[0]!);

      if (forward.closed) {
        return { vertices: forward.path, closed: true };
      }

      const other = neighbours.find((u) => !seen.has(u));
      const backward = other === undefined ? { path: [start] } : walk(other);
      return { vertices: [...backward.path.slice(1).reverse(), ...forward.path], closed: false };
    },

    /** Stores a curve so later cuts keep it whole. */
    keep(curve: { vertices: number[]; closed: boolean }) {
      curves.push(curve);
      return curve;
    },

    /** The nearest point where a ray from `origin` along unit `direction` leaves the mesh, or null. */
    castRay(origin: Vec3, direction: Vec3): Vec3 | null {
      let best = Infinity;

      for (let i = 0; i < tris.length; i += 3) {
        const a = at(tris[i]!);
        const e1 = sub(at(tris[i + 1]!), a);
        const e2 = sub(at(tris[i + 2]!), a);
        const h = cross(direction, e2);
        const det = dot(e1, h);

        if (Math.abs(det) < 1e-12) {
          continue;
        }

        const s = sub(origin, a);
        const u = dot(s, h) / det;

        if (u < 0 || u > 1) {
          continue;
        }

        const q = cross(s, e1);
        const v = dot(direction, q) / det;

        if (v < 0 || u + v > 1) {
          continue;
        }

        const d = dot(e2, q) / det;

        if (d > 1e-6 && d < best) {
          best = d;
        }
      }

      return Number.isFinite(best) ? add(origin, scale(direction, best)) : null;
    }
  };
}

export type CutMesh = ReturnType<typeof createCutMesh>;
