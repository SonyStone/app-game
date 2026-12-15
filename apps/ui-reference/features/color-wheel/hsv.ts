/** Picker coordinates: hue in degrees `[0, 360)`, saturation and value in `[0, 1]`. */
export type Hsv = { h: number; s: number; v: number };

/**
 * Converts `#rrggbb` to HSV. Hue is undefined for grays and saturation for black, so those components are taken from
 * `previous` when given; dragging through white or black then keeps the picker's hue and saturation.
 */
export function hexToHsv(hex: string, previous?: Hsv): Hsv {
  const [r, g, b] = hexToRgb(hex);
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  const v = max;
  const s = max === 0 ? (previous?.s ?? 0) : delta / max;

  if (delta === 0) {
    return { h: previous?.h ?? 0, s, v };
  }

  const sector = max === r ? (g - b) / delta + 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return { h: (((sector * 60) % 360) + 360) % 360, s, v };
}

/** Converts HSV to lowercase `#rrggbb`, rounding each channel to 8 bits. */
export function hsvToHex({ h, s, v }: Hsv): string {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };

  return `#${[channel(5), channel(3), channel(1)]
    .map((value) =>
      Math.round(value * 255)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1, 7), 16) || 0;
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

/** Retain exact edited coordinates while their quantized hex still matches the controlled value. */
export function reconcileHsv(hex: string, previous?: Hsv): Hsv {
  return previous && hsvToHex(previous) === hex.toLowerCase() ? previous : hexToHsv(hex, previous);
}
