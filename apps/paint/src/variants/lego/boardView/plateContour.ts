import { cellGap, panelPadding, type Point, type Rect, type View } from '../board';
import { plateRadius } from '../grid';
import { squircleCornerScale, squircleSteps } from './cutoutPath';

/**
 * Trace the union once. For a wall-mounted surface trace the exposed canvas instead, subtracting it from
 * the viewport. A wall junction is then an ordinary rounded corner of the canvas. Cutouts share this path.
 */
export function plateContour(regions: Rect[], pitch: number, squircle: boolean, holes: Rect[] = [], view?: View) {
  if (!regions.length) {
    return '';
  }

  const radius = plateRadius(pitch - cellGap);
  const scale = squircle ? squircleCornerScale : 1;
  const boxes = view ? [...regions, ...bridges(regions, pitch, view)] : regions;
  const path = view ? ['M0 0H' + view.width + 'V' + view.height + 'H0Z'] : [];

  for (const loop of outlines(boxes, view)) {
    path.push(rounded(loop, radius * scale, squircle, view));
  }

  for (const { left: x, top: y, width: w, height: h } of holes) {
    path.push(
      rounded(
        [
          { x, y },
          { x: x + w, y },
          { x: x + w, y: y + h },
          { x, y: y + h }
        ],
        Math.max(0, radius - panelPadding) * scale,
        squircle
      )
    );
  }

  return path.join(' ');
}

/** Fill only sub-cell gaps sharing a wall. Use the shallower neighbour's depth. */
function bridges(boxes: Rect[], pitch: number, view: View) {
  const result: Rect[] = [];

  for (const vertical of [true, false]) {
    const extent = vertical ? view.width : view.height;
    const along = boxes.map((b) =>
      vertical
        ? { start: b.top, end: b.top + b.height, offset: b.left, depth: b.width }
        : { start: b.left, end: b.left + b.width, offset: b.top, depth: b.height }
    );

    for (const far of [true, false]) {
      const runs = along
        .filter((b) => (far ? Math.abs(b.offset + b.depth - extent) < 0.01 : Math.abs(b.offset) < 0.01))
        .sort((a, b) => a.start - b.start);
      let prev = runs[0];

      for (const next of runs) {
        if (prev && next.start > prev.end + 0.01 && next.start - prev.end < pitch) {
          const depth = Math.min(prev.depth, next.depth);
          const offset = far ? extent - depth : 0;
          const gap = next.start - prev.end;
          result.push(
            vertical
              ? { left: offset, top: prev.end, width: depth, height: gap }
              : { left: prev.end, top: offset, width: gap, height: depth }
          );
        }

        if (!prev || next.end >= prev.end) {
          prev = next;
        }
      }
    }
  }

  return result;
}

/** Coordinate compression gives a shared vertex at every crossing, including fractional pixel edges. */
function outlines(boxes: Rect[], view?: View) {
  const axis = (values: number[], extent?: number) => {
    const raw =
      extent === undefined
        ? values
        : [0, extent, ...values.filter((v) => v > 1e-4 && v < extent - 1e-4)];
    const sorted = [...raw].sort((a, b) => a - b);
    const merged: number[] = [];

    for (const v of sorted) {
      if (!merged.length || v - merged.at(-1)! > 1e-4) {
        merged.push(v);
      }
    }

    return merged;
  };
  const xs = axis(
    boxes.flatMap((b) => [b.left, b.left + b.width]),
    view?.width
  );
  const ys = axis(
    boxes.flatMap((b) => [b.top, b.top + b.height]),
    view?.height
  );
  const cols = xs.length;
  const rows = ys.length;
  const cells = new Uint8Array(cols * rows);

  for (let y = 0; y < rows - 1; y++) {
    for (let x = 0; x < cols - 1; x++) {
      const px = (xs[x]! + xs[x + 1]!) / 2;
      const py = (ys[y]! + ys[y + 1]!) / 2;
      const solid = boxes.some((b) => b.left < px && px < b.left + b.width && b.top < py && py < b.top + b.height);
      cells[y * cols + x] = Number(view ? !solid : solid);
    }
  }

  const edges = new Map<number, number[]>();

  function add(a: number, b: number) {
    const next = edges.get(a) ?? [];
    next.push(b);
    edges.set(a, next);
  }
  cells.forEach((cell, i) => {
    if (!cell) {
      return;
    }

    if (!cells[i - cols]) {
      add(i, i + 1);
    }

    if (!cells[i + 1]) {
      add(i + 1, i + 1 + cols);
    }

    if (!cells[i + cols]) {
      add(i + 1 + cols, i + cols);
    }

    if (!cells[i - 1]) {
      add(i + cols, i);
    }
  });
  const loops: Point[][] = [];
  while (edges.size) {
    const start = edges.keys().next().value!;
    let at = start;
    let direction = 0;
    const loop: number[] = [];
    do {
      const next = edges.get(at)!;
      // At diagonal contacts turn right, keeping the occupied cell on the same side.
      const right = direction === 1 ? cols : direction === cols ? -1 : direction === -1 ? -cols : 1;
      const index = next.indexOf(at + right);
      const to = next.splice(Math.max(0, index), 1)[0]!;

      if (!next.length) {
        edges.delete(at);
      }

      if (direction !== to - at) {
        loop.push(at);
      }
      direction = to - at;
      at = to;
    } while (at !== start);

    const raw = loop.map((i) => ({ x: xs[i % cols]!, y: ys[Math.floor(i / cols)]! }));
    const points = raw.filter((p, i) => {
      const a = raw.at(i - 1)!;
      const b = raw[(i + 1) % raw.length]!;

      return Math.sign(p.x - a.x) !== Math.sign(b.x - p.x) || Math.sign(p.y - a.y) !== Math.sign(b.y - p.y);
    });

    if (points.length >= 3) {
      loops.push(points);
    }
  }

  return loops;
}

function rounded(loop: Point[], radius: number, squircle: boolean, view?: View) {
  const commands: string[] = [];

  for (const [i, p] of loop.entries()) {
    const a = loop.at(i - 1)!;
    const b = loop[(i + 1) % loop.length]!;
    const dx = Math.sign(p.x - a.x);
    const dy = Math.sign(p.y - a.y);
    const ex = Math.sign(b.x - p.x);
    const ey = Math.sign(b.y - p.y);
    const turn = dx * ey - dy * ex;
    const corner =
      view &&
      (Math.abs(p.x) < 0.01 || Math.abs(p.x - view.width) < 0.01) &&
      (Math.abs(p.y) < 0.01 || Math.abs(p.y - view.height) < 0.01);
    const r =
      corner || turn === 0
        ? 0
        : Math.min(radius, Math.hypot(p.x - a.x, p.y - a.y) / 2, Math.hypot(b.x - p.x, b.y - p.y) / 2);
    const start = { x: p.x - dx * r, y: p.y - dy * r };
    commands.push(i ? 'L' : 'M', pair(start.x, start.y));

    if (!r) {
      continue;
    }

    if (squircle) {
      for (const [u, v] of squircleSteps) {
        commands.push('L', pair(start.x + r * (dx * u + ex * (1 - v)), start.y + r * (dy * u + ey * (1 - v))));
      }
    } else {
      commands.push('A', pair(r, r), '0 0', turn > 0 ? '1' : '0', pair(p.x + ex * r, p.y + ey * r));
    }
  }

  return commands.join(' ') + 'Z';
}

function pair(x: number, y: number) {
  return Number(x.toFixed(3)) + ' ' + Number(y.toFixed(3));
}
