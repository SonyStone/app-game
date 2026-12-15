/** Geometry and interpolation settings, in the coordinate system used by the caller. */
export type GridOptions = {
  /** Sorted, finite presets. Logarithmic grids require positive limits and presets. */
  presets: readonly number[];
  min: number;
  max: number;
  current: number;
  right: number;
  y: number;
  viewport: { width: number; height: number };
  cellWidth?: number;
  cellHeight?: number;
  scale?: 'log' | 'linear';
  /** Applied only between presets; exact presets retain their original precision. */
  round?: (value: number) => number;
};

/** Places seven columns left of the hand and aligns the nearest preset's row with the pointer. */
export function placePresetGrid(options: GridOptions) {
  const presets = options.presets.filter((value) => value >= options.min && value <= options.max);
  const cellWidth = options.cellWidth ?? 40;
  const cellHeight = options.cellHeight ?? 46;
  const width = 7 * cellWidth + 8;
  const height = 30 + Math.ceil(presets.length / 7) * cellHeight;
  const nearest = presets.reduce(
    (best, value, index) =>
      Math.abs(value - options.current) < Math.abs(presets[best]! - options.current) ? index : best,
    0
  );
  return {
    ...options,
    presets,
    cellWidth,
    cellHeight,
    width,
    height,
    left: clamp(options.right - width, 4, Math.max(4, options.viewport.width - width - 4)),
    top: clamp(
      options.y - 26 - (Math.floor(nearest / 7) + 0.5) * cellHeight,
      4,
      Math.max(4, options.viewport.height - height - 4)
    )
  };
}

/** Snapshot of an open grid. The caller must choose cell sizes that fit its viewport. */
export type PresetGrid = ReturnType<typeof placePresetGrid>;

/** A live hit, including the exact preset and the thumb's horizontal position inside the cells. */
export type GridPick = { value: number; preset: number; index: number; exact: boolean; row: number; x: number };

/**
 * Hits cells only, excluding header, padding and empty trailing cells. The central 40% holds the exact preset;
 * each remaining edge interpolates halfway to its neighbour, so adjacent cells meet continuously.
 * Log is the default; linear supports ranges containing zero or negative numbers.
 */
export function valueAt(grid: PresetGrid, x: number, y: number): GridPick | undefined {
  const column = Math.floor((x - grid.left - 4) / grid.cellWidth);
  const row = Math.floor((y - grid.top - 26) / grid.cellHeight);
  const index = row * 7 + column;
  const preset = column >= 0 && column < 7 && row >= 0 ? grid.presets[index] : undefined;
  if (preset === undefined) {
    return undefined;
  }

  const center = (column + 0.5) * grid.cellWidth;
  const offset = (x - grid.left - 4 - center) / (grid.cellWidth / 2);
  const toward = Math.max(0, (Math.abs(offset) - 0.4) / 0.6) / 2;
  const neighbour = offset > 0 ? (grid.presets[index + 1] ?? grid.max) : (grid.presets[index - 1] ?? grid.min);
  const raw =
    grid.scale === 'linear' ? preset + (neighbour - preset) * toward : preset * (neighbour / preset) ** toward;
  const value = toward === 0 ? preset : clamp((grid.round ?? Math.round)(raw), grid.min, grid.max);
  return { value, preset, index, exact: value === preset, row, x: toward === 0 ? center : x - grid.left - 4 };
}

/** Tests the full popup including its header. */
export function insideGrid(grid: PresetGrid, x: number, y: number) {
  return x >= grid.left && x <= grid.left + grid.width && y >= grid.top && y <= grid.top + grid.height;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
