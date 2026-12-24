import type { Part } from './board';

/** Fit only the displayed cells. Preserve the grid until a smaller viewport actually needs the space. */
export function fitParts(parts: Part[], columns: number, rows: number): Part[] {
  if (parts.length === 0) {
    return parts;
  }

  // Keep value readouts wide on wrapped toolbars. A second row can use the full width as well.
  if (parts.length > columns && parts.every((part) => part.cell.row === parts[0]!.cell.row && part.span.rows === 1)) {
    let column = 0;
    let row = parts[0]!.cell.row;
    const sorted = [...parts].sort((a, b) => a.cell.column - b.cell.column);
    const start = sorted[0]!.cell.column;
    const wrapped = sorted.map((part) => {
      const width = Math.min(columns - column, part.span.columns);
      const cell = { column: start + column, row };
      column += width;

      if (column === columns) {
        column = 0;
        row++;
      }

      return { ...part, cell, span: { columns: width, rows: 1 } };
    });

    if (wrapped.at(-1)!.cell.row < parts[0]!.cell.row + rows) {
      return wrapped;
    }
  }

  const narrow = compact(parts, 'column', 'columns', columns);
  const short = compact(narrow, 'row', 'rows', rows);
  const left = Math.min(...short.map((part) => part.cell.column));
  const top = Math.min(...short.map((part) => part.cell.row));

  if (
    short.every(
      (part) => part.cell.column + part.span.columns <= left + columns && part.cell.row + part.span.rows <= top + rows
    )
  ) {
    return short;
  }

  // A toolbar of single buttons cannot shrink further. Wrap in reading order, keeping one hit cell per button.
  const ordered = [...short].sort((a, b) => a.cell.row - b.cell.row || a.cell.column - b.cell.column);
  const wrap = (icons: boolean) => {
    let column = 0;
    let row = 0;
    let line = 0;
    return ordered.map((part) => {
      const span = icons ? { columns: 1, rows: 1 } : part.span;

      if (column + span.columns > columns) {
        column = 0;
        row += line;
        line = 0;
      }

      const cell = { column: left + column, row: top + row };
      column += span.columns;
      line = Math.max(line, span.rows);
      return { ...part, cell, span };
    });
  };
  const wrapped = wrap(false);
  return wrapped.some((part) => part.cell.row + part.span.rows > top + rows) ? wrap(true) : wrapped;
}

/** Remove empty tracks first, then tracks shared only by wide/tall controls. Never collapse a button to zero. */
function compact(parts: Part[], axis: 'row' | 'column', size: 'rows' | 'columns', limit: number) {
  const start = (part: Part) => part.cell[axis];
  const end = (part: Part) => start(part) + part.span[size];
  let excess = Math.max(...parts.map(end)) - Math.min(...parts.map(start)) - limit;
  while (excess > 0) {
    let best = 1;
    let track = 0;
    let count = 1;
    const boundaries = [...new Set(parts.flatMap((part) => [start(part), end(part)]))].sort((a, b) => a - b);
    for (let i = 0; i < boundaries.length - 1; i++) {
      const at = boundaries[i]!;
      const crossing = parts.filter((other) => start(other) <= at && end(other) > at);

      if (!crossing.length) {
        track = at;
        count = Math.min(boundaries[i + 1]! - at, excess);
        best = Infinity;
        break;
      }

      const width = Math.min(...crossing.map((other) => other.span[size]));

      if (width > best) {
        track = at;
        best = width;
      }
    }

    if (best <= 1) {
      break;
    }

    parts = parts.map((part) => {
      if (start(part) >= track + count) {
        return { ...part, cell: { ...part.cell, [axis]: start(part) - count } };
      }

      if (end(part) > track) {
        return { ...part, span: { ...part.span, [size]: part.span[size] - count } };
      }

      return part;
    });
    excess -= count;
  }

  return parts;
}
