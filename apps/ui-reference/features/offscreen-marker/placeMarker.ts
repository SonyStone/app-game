/** A projected marker in local CSS pixels; edge is radians clockwise from right, absent inside the safe area. */
export type MarkerPlacement = { x: number; y: number; opacity: number; edge?: number };

/**
 * Projects one world point, supplied by the caller's camera closure, and clamps it inside the viewport.
 * Times use seconds on the same clock. Opacity fades linearly over the last 0.8 seconds, reaching zero at expiry.
 * The default inset is 34 CSS pixels; on tiny viewports it collapses to the centre on each undersized axis.
 * The edge angle uses the original projected point relative to screen centre, before clamping.
 */
export function placeMarker(options: {
  worldToScreen: () => { x: number; y: number };
  screen: { width: number; height: number };
  inset?: number;
  now: number;
  until: number;
}): MarkerPlacement {
  const { worldToScreen, screen, now, until, inset = 34 } = options;
  const point = worldToScreen();
  const marginX = Math.min(Math.max(0, inset), screen.width / 2);
  const marginY = Math.min(Math.max(0, inset), screen.height / 2);
  const x = Math.min(Math.max(point.x, marginX), screen.width - marginX);
  const y = Math.min(Math.max(point.y, marginY), screen.height - marginY);
  const opacity = Math.max(0, Math.min(1, (until - now) / (800 / 1000)));

  if (x === point.x && y === point.y) {
    return { x, y, opacity };
  }

  return { x, y, opacity, edge: Math.atan2(point.y - screen.height / 2, point.x - screen.width / 2) };
}
