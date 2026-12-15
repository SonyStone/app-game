/** One observer's normalized suspicion and authoritative detection flag. */
export type WatcherAwareness = { suspicion: number; sees: boolean };

/** Derive each eye, the strongest suspicion bar, and a binary rim from observers. */
export function awarenessHud(watchers: readonly WatcherAwareness[]) {
  const eyes = watchers.map(({ suspicion, sees }) => {
    const value = clampSuspicion(suspicion);
    return {
      visible: value > 0.02 || sees,
      opacity: 0.35 + 0.65 * value,
      state: sees ? ('seen' as const) : ('suspected' as const)
    };
  });
  const suspicion = Math.max(0, ...watchers.map((watcher) => clampSuspicion(watcher.suspicion)));
  const seenCount = watchers.filter((watcher) => watcher.sees).length;

  return { eyes, suspicion, barPercent: suspicion * 100, rimOpacity: seenCount > 0 ? 1 : 0, seenCount };
}

/** World or viewport coordinates, with positive y pointing down. */
export type Point = { x: number; y: number };

/** Project a world point into viewport-local CSS pixels, then apply a pixel icon offset.
 * Camera x/y is the world's top-left; width/height is its visible world extent.
 * Recompute whenever the camera, viewport, or world point changes. Never multiply by devicePixelRatio.
 */
export function worldToScreen(
  point: Point,
  camera: Point & { width: number; height: number },
  viewport: { width: number; height: number },
  offset: Point = { x: 0, y: 0 }
): Point {
  return {
    x: ((point.x - camera.x) / camera.width) * viewport.width + offset.x,
    y: ((point.y - camera.y) / camera.height) * viewport.height + offset.y
  };
}

/** Test a circular view cone in world units. Angle and half-angle are in radians. */
export function insideViewCone(point: Point, watcher: Point & { angle: number; range: number; halfAngle: number }) {
  const dx = point.x - watcher.x;
  const dy = point.y - watcher.y;
  const distance = Math.hypot(dx, dy);
  return (
    distance <= watcher.range &&
    (distance === 0 ||
      (dx * Math.cos(watcher.angle) + dy * Math.sin(watcher.angle)) / distance >= Math.cos(watcher.halfAngle))
  );
}

/** Advance demo suspicion at 0.65/s inside a cone and decay at 0.5/s outside. */
export function advanceSuspicion(value: number, inside: boolean, seconds: number) {
  return clampSuspicion(value + (inside ? 0.65 : -0.5) * Math.max(0, seconds));
}

function clampSuspicion(value: number) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}
