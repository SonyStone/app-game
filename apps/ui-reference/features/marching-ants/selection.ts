/** Document coordinates in the demo's 100 by 100 picture. */
export type Point = Readonly<{ x: number; y: number }>;
/** A rectangle or ellipse combined with the existing mask at pointer release. */
export type SelectionOperation = {
  from: Point;
  to: Point;
  shape: 'rectangle' | 'ellipse';
  mode: 'replace' | 'add' | 'subtract';
};

/** Rasterize boolean selection operations at half a document unit. Returns a fresh mask. */
export function combineSelection(previous: Uint8Array, operation: SelectionOperation) {
  const mask = operation.mode === 'replace' ? new Uint8Array(200 * 200) : previous.slice();
  const left = Math.min(operation.from.x, operation.to.x);
  const top = Math.min(operation.from.y, operation.to.y);
  const width = Math.abs(operation.to.x - operation.from.x);
  const height = Math.abs(operation.to.y - operation.from.y);
  if (!width || !height) {
    return mask;
  }

  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < 200; x++) {
      const u = ((x + 0.5) / 2 - left) / width;
      const v = ((y + 0.5) / 2 - top) / height;
      const inside =
        operation.shape === 'rectangle'
          ? u >= 0 && u <= 1 && v >= 0 && v <= 1
          : (u - 0.5) ** 2 + (v - 0.5) ** 2 <= 0.25;
      if (inside) {
        mask[y * 200 + x] = operation.mode === 'subtract' ? 0 : 1;
      }
    }
  }
  return mask;
}

/** Trace exposed cell edges into closed rings, including holes and disconnected islands. */
export function selectionRings(mask: Uint8Array): Point[][] {
  const edges = new Map<number, number[]>();
  const add = (x: number, y: number, xx: number, yy: number) => {
    const start = y * 201 + x;
    edges.set(start, [...(edges.get(start) ?? []), yy * 201 + xx]);
  };
  const selected = (x: number, y: number) => x >= 0 && y >= 0 && x < 200 && y < 200 && mask[y * 200 + x];
  for (let y = 0; y < 200; y++) {
    for (let x = 0; x < 200; x++) {
      if (!selected(x, y)) {
        continue;
      }
      if (!selected(x, y - 1)) {
        add(x, y, x + 1, y);
      }
      if (!selected(x + 1, y)) {
        add(x + 1, y, x + 1, y + 1);
      }
      if (!selected(x, y + 1)) {
        add(x + 1, y + 1, x, y + 1);
      }
      if (!selected(x - 1, y)) {
        add(x, y + 1, x, y);
      }
    }
  }
  const rings: Point[][] = [];
  while (edges.size) {
    const start = edges.keys().next().value!;
    let at = start;
    const ring: Point[] = [];
    do {
      ring.push({ x: (at % 201) / 2, y: Math.floor(at / 201) / 2 });
      const next = edges.get(at)!;
      const end = next.pop()!;
      if (!next.length) {
        edges.delete(at);
      }
      at = end;
    } while (at !== start);
    rings.push(ring);
  }
  return rings;
}
