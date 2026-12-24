/**
 * What an adjustment layer makes of every color, sampled: encoded sRGB in and out, RGBA bytes with opaque alpha.
 * Immutable. The compositors interpolate between the samples, on the CPU with {@link adjustColor} and on the GPU with
 * `blendFragment` of `@app-game/paint-gpu`.
 */
export type ColorTable = {
  /** The results for the 256 grays. They say it all, channel by channel, when there is no `cube`. */
  ramp: Uint8Array;
  /** The results for `side`³ evenly spaced colors, red fastest, then green; present when channels mix. */
  cube?: { side: number; colors: Uint8Array };
};

/** Writes what `table` makes of straight encoded color `color`, 0–1 per channel, into `out`. */
export function adjustColor(table: ColorTable, color: readonly number[], out: number[]) {
  const { ramp, cube } = table;
  if (!cube) {
    for (let channel = 0; channel < 3; channel++) {
      const place = clamp01(color[channel]!) * 255;
      const low = Math.floor(place);
      const from = ramp[low * 4 + channel]!;
      const to = ramp[Math.min(255, low + 1) * 4 + channel]!;
      out[channel] = (from + (to - from) * (place - low)) / 255;
    }

    return;
  }

  const last = cube.side - 1;
  const place = [0, 0, 0];
  const cell = [0, 0, 0];
  for (let channel = 0; channel < 3; channel++) {
    const value = clamp01(color[channel]!) * last;
    cell[channel] = Math.min(last - 1, Math.floor(value));
    place[channel] = value - cell[channel]!;
  }

  out[0] = out[1] = out[2] = 0;
  for (let corner = 0; corner < 8; corner++) {
    let weight = 1;
    let index = 0;
    for (let channel = 2; channel >= 0; channel--) {
      const upper = (corner >> channel) & 1;
      weight *= upper ? place[channel]! : 1 - place[channel]!;
      index = index * cube.side + cell[channel]! + upper;
    }

    for (let channel = 0; channel < 3; channel++) {
      out[channel] = out[channel]! + (cube.colors[index * 4 + channel]! * weight) / 255;
    }
  }
}

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}
