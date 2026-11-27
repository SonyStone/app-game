/** `value` within `min`…`max`; `min` wins when the range is empty. */
export function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

/** A brush size for display: tenths below 10 px, whole pixels above. */
export function formatSize(size: number) {
  return size < 10 ? size.toFixed(1).replace(/\.0$/, '') : String(Math.round(size));
}
