/** Camera center in document units, inverse magnification and rotation in radians. Zoom must be positive. */
export type Camera = { x: number; y: number; zoom: number; rotation: number };

/**
 * Plans the smooth zoom-and-pan path between two cameras from van Wijk and Nuij, "Smooth and efficient zooming and
 * panning" (2003): the view pulls back while travelling and settles in on arrival, moving at a steady apparent speed.
 * `at` maps linear progress in [0, 1] to a camera on the path; `duration` in milliseconds grows with the logarithm of
 * the path's perceived length, so short hops stay brisk and long journeys unhurried without dragging. Rotation turns
 * the shorter way.
 */
export function planFlight(from: Camera, to: Camera) {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const turn = Math.atan2(Math.sin(to.rotation - from.rotation), Math.cos(to.rotation - from.rotation));
  const path = zoomPath(from.zoom, to.zoom, distance);

  return {
    duration: Math.min(maxFlightMs, minFlightMs + msPerPathLog * Math.log1p(path.length)),

    at(progress: number): Camera {
      if (progress <= 0) {
        return { ...from };
      }

      if (progress >= 1) {
        return { ...to };
      }

      const { travelled, zoom } = path.at(progress);
      const along = distance > 0 ? travelled / distance : 0;

      return {
        x: from.x + (to.x - from.x) * along,
        y: from.y + (to.y - from.y) * along,
        zoom,
        rotation: from.rotation + turn * progress
      };
    }
  };
}

/** Returns the camera at linear `progress` along the flight from one camera to another; see planFlight. */
export function flyCamera(from: Camera, to: Camera, progress: number) {
  return planFlight(from, to).at(progress);
}

/**
 * How strongly flights trade zooming out for panning: van Wijk and Nuij recommend about 1.4, which pulls back until
 * both ends are in view. Lower values pan more and pull back less.
 */
const rho = 0.55;

/** Shortest flight, for tiny hops and pure rotations. */
const minFlightMs = 1100;

/** Longest flight, however far apart the views are. */
const maxFlightMs = 4000;

/** Milliseconds added per unit of log(1 + path length): longer journeys take longer, with diminishing returns. */
const msPerPathLog = 1000;

/**
 * Parametrises the optimal path from view width `w0` to `w1` across `distance` (van Wijk and Nuij, equations 9-11).
 * Returns its perceived length and, for progress in [0, 1], the distance travelled and the view width.
 */
function zoomPath(w0: number, w1: number, distance: number) {
  const rho2 = rho * rho;

  // Without travel, zoom geometrically at the same apparent speed.
  if (distance < 1e-9) {
    const length = Math.abs(Math.log(w1 / w0)) / rho;

    return {
      length,
      at: (progress: number) => ({ travelled: 0, zoom: w0 * (w1 / w0) ** progress })
    };
  }

  const b0 = (w1 * w1 - w0 * w0 + rho2 * rho2 * distance * distance) / (2 * w0 * rho2 * distance);
  const b1 = (w1 * w1 - w0 * w0 - rho2 * rho2 * distance * distance) / (2 * w1 * rho2 * distance);
  // ln(√(b² + 1) − b), written as −asinh(b) to stay accurate when b is large.
  const r0 = -Math.asinh(b0);
  const r1 = -Math.asinh(b1);
  const length = (r1 - r0) / rho;

  return {
    length,
    at(progress: number) {
      const s = progress * length;
      const coshR0 = Math.cosh(r0);

      return {
        travelled: (w0 / rho2) * (coshR0 * Math.tanh(rho * s + r0) - Math.sinh(r0)),
        zoom: (w0 * coshR0) / Math.cosh(rho * s + r0)
      };
    }
  };
}

/** Zero-velocity, zero-acceleration easing for timed flights; scrubbing uses linear path progress. */
export function easeFlight(t: number) {
  return t * t * t * (t * (6 * t - 15) + 10);
}
