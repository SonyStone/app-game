/**
 * Moves the first history entry within CIE76 `threshold` of `color` to the front, or prepends `color`.
 * Inputs are opaque sRGB #rrggbb strings. Preserves the existing representative and other entries' order;
 * removes exact repeats of that representative, does not mutate or truncate history, and uses a strict threshold.
 */
export function mergeSimilar(history: readonly string[], color: string, threshold = similarColorDistance): string[] {
  const kept = history.find((entry) => labDistance(entry, color) < threshold) ?? color;
  return [kept, ...history.filter((entry) => entry !== kept)];
}

/** Default CIE76 distance for merging near-identical recent colours. */
export const similarColorDistance = 4;

/** CIE76 distance in D65 L*a*b*, with sRGB's transfer function and white point. */
export function labDistance(first: string, second: string): number {
  const one = hexToLab(first);
  const two = hexToLab(second);
  return Math.hypot(one.l - two.l, one.a - two.a, one.b - two.b);
}

function hexToLab(hex: string) {
  const value = Number.parseInt(hex.slice(1, 7), 16) || 0;
  const [r, g, b] = [value >> 16, (value >> 8) & 255, value & 255].map((channel) => {
    const encoded = channel / 255;
    return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const [fx, fy, fz] = [x, y, z].map((t) => {
    const edge = 6 / 29;
    return t > edge ** 3 ? Math.cbrt(t) : t / (3 * edge ** 2) + 4 / 29;
  }) as [number, number, number];
  return { l: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}
