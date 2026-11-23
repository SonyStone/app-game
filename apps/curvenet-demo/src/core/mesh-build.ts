import { add, cross, dot, length, normalize, scale, sub, type Vec3 } from './vec3';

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

/**
 * Shortest edge path from `from` to `to` that keeps close to the plane through
 * `planePoint` with unit normal `planeNormal`: each edge costs its length plus
 * `stiffness` times its distance from the plane. Vertices in `blocked` are
 * never entered, except `to`.
 *
 * @returns Vertices from `from` to `to`, both included.
 * @throws Error when `to` cannot be reached.
 */
export function guidedPath(
  positions: Float64Array,
  neighbours: number[][],
  from: number,
  to: number,
  planePoint: Vec3,
  planeNormal: Vec3,
  stiffness: number,
  blocked: Set<number>
): number[] {
  const count = neighbours.length;
  const cost = new Float64Array(count).fill(Infinity);
  const previous = new Int32Array(count).fill(-1);
  const heap = new MinHeap();
  const offPlane = (v: number) => Math.abs(dot(sub(read(positions, v), planePoint), planeNormal));
  cost[from] = 0;
  heap.push(from, 0);

  while (heap.size > 0) {
    const [v, c] = heap.pop();

    if (c > cost[v]! || v === to) {
      if (v === to) {
        break;
      }

      continue;
    }

    for (const u of neighbours[v]!) {
      if (blocked.has(u) && u !== to) {
        continue;
      }

      const step = length(sub(read(positions, u), read(positions, v)));
      const next = c + step * (1 + (stiffness * (offPlane(u) + offPlane(v))) / 2);

      if (next < cost[u]!) {
        cost[u] = next;
        previous[u] = v;
        heap.push(u, next);
      }
    }
  }

  if (!Number.isFinite(cost[to]!)) {
    throw new Error(`No path from vertex ${from} to ${to}`);
  }

  const path = [to];

  while (path[path.length - 1] !== from) {
    path.push(previous[path[path.length - 1]!]!);
  }

  return path.reverse();
}

export function read(positions: ArrayLike<number>, v: number): Vec3 {
  return [positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!];
}

/** Binary min-heap of (item, key) pairs; stale entries are skipped by the caller. */
class MinHeap {
  private items: number[] = [];
  private keys: number[] = [];

  get size() {
    return this.items.length;
  }

  push(item: number, key: number) {
    this.items.push(item);
    this.keys.push(key);
    let i = this.items.length - 1;

    while (i > 0) {
      const parent = (i - 1) >> 1;

      if (this.keys[parent]! <= key) {
        break;
      }

      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): [number, number] {
    const top: [number, number] = [this.items[0]!, this.keys[0]!];
    const lastItem = this.items.pop()!;
    const lastKey = this.keys.pop()!;

    if (this.items.length > 0) {
      this.items[0] = lastItem;
      this.keys[0] = lastKey;
      let i = 0;

      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;

        if (l < this.items.length && this.keys[l]! < this.keys[m]!) {
          m = l;
        }

        if (r < this.items.length && this.keys[r]! < this.keys[m]!) {
          m = r;
        }

        if (m === i) {
          break;
        }

        this.swap(i, m);
        i = m;
      }
    }

    return top;
  }

  private swap(a: number, b: number) {
    [this.items[a], this.items[b]] = [this.items[b]!, this.items[a]!];
    [this.keys[a], this.keys[b]] = [this.keys[b]!, this.keys[a]!];
  }
}
