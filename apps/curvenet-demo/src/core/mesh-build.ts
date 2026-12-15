import { add, cross, length, normalize, scale, sub, type Vec3 } from './vec3';

/** A triangle mesh with positions as xyz per vertex. */
export type TriMesh = { positions: Float64Array; triangles: Uint32Array };

/**
 * Renumbers the vertices in reverse Cuthill–McKee order, which keeps the mesh
 * Laplacian narrowly banded so the envelope Cholesky factor stays small.
 *
 * @returns The renumbered mesh and `order`, where `order[newIndex]` is the old index.
 */
export function reorderCuthillMcKee(mesh: TriMesh): TriMesh & { order: Int32Array } {
  const neighbours = vertexNeighbours(mesh);
  const count = neighbours.length;
  const order: number[] = [];
  const seen = new Uint8Array(count);
  const degree = (v: number) => neighbours[v]!.length;

  while (order.length < count) {
    let start = -1;

    for (let v = 0; v < count; v++) {
      if (!seen[v] && (start < 0 || degree(v) < degree(start))) {
        start = v;
      }
    }

    const queue = [start];
    seen[start] = 1;

    for (let head = 0; head < queue.length; head++) {
      const v = queue[head]!;
      order.push(v);
      const next = neighbours[v]!.filter((u) => !seen[u]).sort((a, b) => degree(a) - degree(b));

      for (const u of next) {
        seen[u] = 1;
        queue.push(u);
      }
    }
  }

  order.reverse();
  const newIndex = new Int32Array(count);
  order.forEach((old, i) => {
    newIndex[old] = i;
  });

  const positions = new Float64Array(count * 3);
  order.forEach((old, i) => positions.set(mesh.positions.subarray(old * 3, old * 3 + 3), i * 3));
  return { positions, triangles: mesh.triangles.map((v) => newIndex[v]!), order: Int32Array.from(order) };
}

/** Sorted, unique neighbours of every vertex. */
export function vertexNeighbours(mesh: TriMesh): number[][] {
  const sets = Array.from({ length: mesh.positions.length / 3 }, () => new Set<number>());
  const t = mesh.triangles;

  for (let i = 0; i < t.length; i += 3) {
    for (let c = 0; c < 3; c++) {
      sets[t[i + c]!]!.add(t[i + ((c + 1) % 3)]!);
      sets[t[i + c]!]!.add(t[i + ((c + 2) % 3)]!);
    }
  }

  return sets.map((s) => [...s].sort((a, b) => a - b));
}

/** Area-weighted vertex normals. */
export function vertexNormals(mesh: TriMesh): Vec3[] {
  const normals: Vec3[] = Array.from({ length: mesh.positions.length / 3 }, () => [0, 0, 0]);
  const t = mesh.triangles;

  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [read(mesh.positions, t[i]!), read(mesh.positions, t[i + 1]!), read(mesh.positions, t[i + 2]!)];
    const n = cross(sub(b, a), sub(c, a));

    for (let k = 0; k < 3; k++) {
      normals[t[i + k]!] = add(normals[t[i + k]!]!, n);
    }
  }

  return normals.map(normalize);
}

export function read(positions: ArrayLike<number>, v: number): Vec3 {
  return [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
}
