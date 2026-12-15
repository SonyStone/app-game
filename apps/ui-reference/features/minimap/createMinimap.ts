/** A point in document units or local overview pixels, depending on the API. */
export type Point = { x: number; y: number };

/** Finite document bounds with positive width and height. */
export type WorldBounds = { left: number; right: number; bottom: number; top: number };

/** Controlled camera inputs. Corners must follow the viewport perimeter, including rotation. */
export type MinimapOptions = {
  bounds: () => WorldBounds;
  corners: () => readonly Point[];
  size: () => { width: number; height: number };
  /** Physical width of one world X unit relative to one Y unit. Defaults to 1. */
  aspect?: () => number;
  /** Set for world coordinates whose Y axis points up. Defaults to false. */
  invertedY?: boolean;
  /** Receives a center clamped to document bounds; does not change zoom or rotation. */
  onCenter: (point: Point) => void;
};

/**
 * Fits a document into an overview, clips its viewport polygon and navigates a controlled camera.
 * Accessors track the caller's reactive inputs. Sizes may be zero before layout; navigation then does nothing.
 * Pointer methods take overview-local pixels. Only the pointer that begins a gesture can move or end it.
 * A marker drag preserves its grab offset; a background press jumps immediately and can continue dragging.
 */
export function createMinimap(options: MinimapOptions) {
  let drag: { id: number; offset: Point } | undefined;

  const transform = () => {
    const bounds = options.bounds();
    const size = options.size();
    const aspect = options.aspect?.() ?? 1;
    const width = (bounds.right - bounds.left) * aspect;
    const height = bounds.top - bounds.bottom;
    const scale =
      width > 0 && height > 0 && aspect > 0 ? Math.max(0, Math.min(size.width / width, size.height / height)) : 0;
    return {
      scaleX: scale * aspect,
      scaleY: options.invertedY ? -scale : scale,
      x: (size.width - width * scale) / 2 - bounds.left * scale * aspect,
      y: (size.height - height * scale) / 2 + (options.invertedY ? bounds.top * scale : -bounds.bottom * scale)
    };
  };
  const toOverview = (point: Point): Point => {
    const t = transform();
    return { x: t.x + point.x * t.scaleX, y: t.y + point.y * t.scaleY };
  };
  const toWorld = (point: Point): Point | undefined => {
    const t = transform();
    if (!t.scaleX || !t.scaleY) {
      return undefined;
    }

    return { x: (point.x - t.x) / t.scaleX, y: (point.y - t.y) / t.scaleY };
  };
  const center = (): Point => {
    const corners = options.corners();
    return corners.reduce(
      (sum, point) => ({ x: sum.x + point.x / corners.length, y: sum.y + point.y / corners.length }),
      { x: 0, y: 0 }
    );
  };
  const centerOn = (point: Point) => {
    const b = options.bounds();
    options.onCenter({
      x: Math.max(b.left, Math.min(b.right, point.x)),
      y: Math.max(b.bottom, Math.min(b.top, point.y))
    });
  };
  const jump = (point: Point) => {
    const world = toWorld(point);
    if (world) {
      centerOn(world);
    }
  };

  return {
    transform,
    toOverview,
    toWorld,
    center,
    /** Visible marker, clipped as a polygon rather than an axis-aligned bounding rectangle. */
    marker: () => clipPolygon(options.corners(), options.bounds()).map(toOverview),
    centerOn,
    jump,
    /** Keyboard activation centers the whole document. */
    reset: () => {
      const b = options.bounds();
      centerOn({ x: (b.left + b.right) / 2, y: (b.bottom + b.top) / 2 });
    },
    begin(id: number, point: Point, onMarker: boolean) {
      const world = toWorld(point);
      if (drag || !world) {
        return;
      }

      const current = center();
      drag = { id, offset: onMarker ? { x: current.x - world.x, y: current.y - world.y } : { x: 0, y: 0 } };
      if (!onMarker) {
        centerOn(world);
      }
    },
    move(id: number, point: Point) {
      const world = toWorld(point);
      if (drag?.id === id && world) {
        centerOn({ x: world.x + drag.offset.x, y: world.y + drag.offset.y });
      }
    },
    end(id: number) {
      if (drag?.id === id) {
        drag = undefined;
      }
    },
    /** Clears gesture ownership without changing camera state; safe during disposal. */
    cancel() {
      drag = undefined;
    }
  };
}

/** Clips an ordered convex viewport against the four document edges. */
function clipPolygon(corners: readonly Point[], b: WorldBounds): Point[] {
  let polygon = [...corners];
  const edges: { axis: 'x' | 'y'; bound: number; direction: number }[] = [
    { axis: 'x', bound: b.left, direction: 1 },
    { axis: 'x', bound: b.right, direction: -1 },
    { axis: 'y', bound: b.bottom, direction: 1 },
    { axis: 'y', bound: b.top, direction: -1 }
  ];
  for (const { axis, bound, direction } of edges) {
    const input = polygon;
    polygon = [];
    for (let index = 0; index < input.length; index++) {
      const a = input[index]!;
      const c = input[(index + 1) % input.length]!;
      const insideA = (a[axis] - bound) * direction >= 0;
      const insideC = (c[axis] - bound) * direction >= 0;
      if (insideA) {
        polygon.push(a);
      }
      if (insideA !== insideC) {
        const t = (bound - a[axis]) / (c[axis] - a[axis]);
        polygon.push({ x: a.x + (c.x - a.x) * t, y: a.y + (c.y - a.y) * t });
      }
    }
  }
  return polygon;
}
