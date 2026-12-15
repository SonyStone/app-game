import type { Point } from './createReticle';

/** A solid wall segment, in the same coordinates as the aim. */
export type Wall = { from: Point; to: Point };

/**
 * Cast toward aim, stopping at the closest wall or circular target, within nonnegative reach.
 * Target radius must be positive. Ties favor walls. A shallow circle impact is a glance; this is illustrative geometry,
 * not Tanki's armor, ricochet, spread, blast or grenade simulation.
 * A zero-length aim has no direction and returns a miss at the origin.
 */
export function forecastLine(options: {
  origin: Point;
  aim: Point;
  reach: number;
  walls: readonly Wall[];
  target: Point & { radius: number };
}) {
  const { origin, aim, target, walls } = options;
  const distance = Math.hypot(aim.x - origin.x, aim.y - origin.y);
  const direction =
    distance > 0 ? { x: (aim.x - origin.x) / distance, y: (aim.y - origin.y) / distance } : { x: 0, y: 0 };
  let length = distance > 0 ? Math.max(0, options.reach) : 0;
  let verdict: 'miss' | 'hit' | 'glance' | 'blocked' = 'miss';
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const along = dx * direction.x + dy * direction.y;
  const perpendicular = Math.max(0, dx * dx + dy * dy - along * along);
  const discriminant = target.radius ** 2 - perpendicular;
  if (distance > 0 && discriminant >= 0) {
    const entry = Math.max(0, along - Math.sqrt(discriminant));
    if (along + Math.sqrt(discriminant) >= 0 && entry <= length) {
      length = entry;
      verdict = Math.sqrt(discriminant) / target.radius < 0.4 ? 'glance' : 'hit';
    }
  }

  for (const wall of walls) {
    const edge = { x: wall.to.x - wall.from.x, y: wall.to.y - wall.from.y };
    const offset = { x: wall.from.x - origin.x, y: wall.from.y - origin.y };
    const denominator = cross(direction, edge);
    if (Math.abs(denominator) < 1e-9) {
      if (distance > 0 && Math.abs(cross(offset, direction)) < 1e-9) {
        const a = offset.x * direction.x + offset.y * direction.y;
        const b = a + edge.x * direction.x + edge.y * direction.y;
        const entry = Math.max(0, Math.min(a, b));
        if (Math.max(a, b) >= 0 && entry <= length) {
          length = entry;
          verdict = 'blocked';
        }
      }

      continue;
    }

    const t = cross(offset, edge) / denominator;
    const u = cross(offset, direction) / denominator;
    if (t >= 0 && t <= length && u >= 0 && u <= 1) {
      length = t;
      verdict = 'blocked';
    }
  }

  const end = { x: origin.x + direction.x * length, y: origin.y + direction.y * length };
  const tick =
    verdict === 'blocked'
      ? {
          from: { x: end.x - direction.y * 6, y: end.y + direction.x * 6 },
          to: { x: end.x + direction.y * 6, y: end.y - direction.x * 6 }
        }
      : undefined;
  return { end, verdict, tick, outOfRange: distance > Math.max(0, options.reach) };
}

function cross(a: Point, b: Point) {
  return a.x * b.y - a.y * b.x;
}
