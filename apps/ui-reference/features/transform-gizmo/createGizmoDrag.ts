/** Screen position in one consistent coordinate system, typically CSS pixels. */
export type Point = { x: number; y: number };
/** World-space vector or position. */
export type Vec3 = readonly [number, number, number];
/** A forward ray, supplied using camera matrices frozen at pointerdown. */
export type Ray = { origin: Vec3; direction: Vec3 };

/** Freeze an axis and its projected pixels per world unit; return absolute positions, or undefined for a collapsed axis. */
export function createAxisDrag(origin: Vec3, axis: Vec3, screenAxis: Point, pointer: Point) {
  const start: Vec3 = [...origin];
  const direction: Vec3 = [...axis];
  const projected = { ...screenAxis };
  const down = { ...pointer };
  const lengthSquared = projected.x ** 2 + projected.y ** 2;

  if (lengthSquared < 1e-6) {
    return undefined;
  }

  return (next: Point): Vec3 => {
    const distance = ((next.x - down.x) * projected.x + (next.y - down.y) * projected.y) / lengthSquared;
    return add(start, scale(direction, distance));
  };
}

/** Freeze a plane and grab offset. Invalid initial intersections reject the drag; later parallel rays leave the caller's value unchanged. */
export function createPlaneDrag(origin: Vec3, normal: Vec3, pointer: Point, rayAt: (point: Point) => Ray) {
  const startOrigin: Vec3 = [...origin];
  const frozenNormal: Vec3 = [...normal];
  const start = intersectPlane(rayAt(pointer), startOrigin, frozenNormal);

  if (!start) {
    return undefined;
  }

  return (next: Point): Vec3 | undefined => {
    const current = intersectPlane(rayAt(next), startOrigin, frozenNormal);
    return current ? add(startOrigin, subtract(current, start)) : undefined;
  };
}

/** Freeze an orthonormal ring basis. Returns accumulated radians; edge-on rings use the grabbed projected tangent. */
export function createRingDrag(options: {
  origin: Vec3;
  a: Vec3;
  b: Vec3;
  radius: number;
  pointer: Point;
  ringAngle: number;
  /** Both adapters must close over the camera snapshot, never the moving object. */
  rayAt: (point: Point) => Ray;
  project: (point: Vec3) => Point;
}) {
  const origin: Vec3 = [...options.origin];
  const a: Vec3 = [...options.a];
  const b: Vec3 = [...options.b];
  const normal: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const pointer = { ...options.pointer };
  const ray = options.rayAt(pointer);
  const initial = angleAt(pointer);
  const tangentMode =
    Math.abs(dot(ray.direction, normal)) / Math.hypot(...ray.direction) < 0.08 || initial === undefined;
  const before = projectAngle(options.ringAngle - 0.01);
  const after = projectAngle(options.ringAngle + 0.01);
  const tangent = { x: (after.x - before.x) / 0.02, y: (after.y - before.y) / 0.02 };
  const lengthSquared = tangent.x ** 2 + tangent.y ** 2;
  let previous = initial;
  let angle = 0;

  return (next: Point): number => {
    if (tangentMode) {
      if (lengthSquared > 1) {
        angle = ((next.x - pointer.x) * tangent.x + (next.y - pointer.y) * tangent.y) / lengthSquared;
      }
    } else {
      const current = angleAt(next);

      if (current !== undefined && previous !== undefined) {
        angle += Math.atan2(Math.sin(current - previous), Math.cos(current - previous));
      }

      // Keep the last valid radial direction when the pointer crosses the dead zone.
      if (current !== undefined) {
        previous = current;
      }
    }

    return angle;
  };

  function angleAt(point: Point) {
    const hit = intersectPlane(options.rayAt(point), origin, normal);

    if (!hit) {
      return undefined;
    }

    const radial = subtract(hit, origin);
    const u = dot(radial, a);
    const v = dot(radial, b);
    return Math.hypot(u, v) < options.radius * 0.05 ? undefined : Math.atan2(v, u);
  }

  function projectAngle(angle: number) {
    return options.project(
      add(origin, add(scale(a, options.radius * Math.cos(angle)), scale(b, options.radius * Math.sin(angle))))
    );
  }
}

/** Unit quaternion in XYZW order, mapping object coordinates to world coordinates. */
export type Quaternion = readonly [number, number, number, number];

/** Frozen projected-distance ratio. Rejects a collapsed axis or a grab at its origin; positive scales stop at 0.05. */
export function createAxisScale(center: Point, axis: Point, pointer: Point) {
  const c = { ...center };
  const a = { ...axis };
  const length = Math.hypot(a.x, a.y);
  const initial = (pointer.x - c.x) * a.x + (pointer.y - c.y) * a.y;
  if (length < 1e-6 || Math.abs(initial) < length * 2) {
    return undefined;
  }

  return (next: Point) => Math.max(0.05, ((next.x - c.x) * a.x + (next.y - c.y) * a.y) / initial);
}

/** Uniform scaling uses a frozen diagonal screen axis, including a stable virtual offset for center grabs. */
export function createUniformScale(pointer: Point, radius = 90) {
  const down = { ...pointer };
  return (next: Point) => Math.max(0.05, 1 + (next.x - down.x - next.y + down.y) / radius);
}

/** View-axis rotation with branch-cut unwrapping and a two-pixel center dead zone. */
export function createViewRingDrag(center: Point, pointer: Point) {
  const c = { ...center };
  let previous = Math.atan2(pointer.y - c.y, pointer.x - c.x);
  let angle = 0;
  return (next: Point) => {
    if (Math.hypot(next.x - c.x, next.y - c.y) < 2) {
      return angle;
    }

    const current = Math.atan2(next.y - c.y, next.x - c.x);
    angle += Math.atan2(Math.sin(current - previous), Math.cos(current - previous));
    previous = current;
    return angle;
  };
}

/** Arcball rotation relative to pointerdown. The camera basis, center and radius remain frozen; outside points use the sphere's rim. */
export function createTrackballDrag(
  center: Point,
  radius: number,
  pointer: Point,
  right: Vec3,
  up: Vec3,
  toward: Vec3
) {
  const c = { ...center };
  const r: Vec3 = [...right],
    u: Vec3 = [...up],
    n: Vec3 = [...toward];
  const start = sphere(pointer);
  return (next: Point): Quaternion => {
    const end = sphere(next);
    const axis: Vec3 = [
      start[1] * end[2] - start[2] * end[1],
      start[2] * end[0] - start[0] * end[2],
      start[0] * end[1] - start[1] * end[0]
    ];
    const cosine = Math.max(-1, Math.min(1, dot(start, end)));
    if (cosine < -0.999999) {
      const helper: Vec3 = Math.abs(start[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      return axisQuaternion(
        [
          start[1] * helper[2] - start[2] * helper[1],
          start[2] * helper[0] - start[0] * helper[2],
          start[0] * helper[1] - start[1] * helper[0]
        ],
        Math.PI
      );
    }

    const q = [...axis, 1 + cosine] as const;
    const length = Math.hypot(...q);
    return [q[0] / length, q[1] / length, q[2] / length, q[3] / length];
  };

  function sphere(point: Point): Vec3 {
    const x = (point.x - c.x) / radius,
      y = (c.y - point.y) / radius;
    const length = Math.hypot(x, y);
    return length > 1
      ? add(scale(r, x / length), scale(u, y / length))
      : add(add(scale(r, x), scale(u, y)), scale(n, Math.sqrt(1 - length * length)));
  }
}

/** Rotation about a nonzero world axis. */
export function axisQuaternion(axis: Vec3, angle: number): Quaternion {
  const s = Math.sin(angle / 2) / Math.hypot(...axis);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

/** Compose world rotation `a` after orientation `b`, normalizing to prevent numerical drift. */
export function multiplyQuaternion(a: Quaternion, b: Quaternion): Quaternion {
  const [x, y, z, w] = a,
    [i, j, k, l] = b;
  const q = [
    w * i + x * l + y * k - z * j,
    w * j - x * k + y * l + z * i,
    w * k + x * j - y * i + z * l,
    w * l - x * i - y * j - z * k
  ] as const;
  const length = Math.hypot(...q);
  return [q[0] / length, q[1] / length, q[2] / length, q[3] / length];
}

/** Transform an object-space vector by a unit quaternion. */
export function rotateVector(q: Quaternion, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const t: Vec3 = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [
    v[0] + w * t[0] + y * t[2] - z * t[1],
    v[1] + w * t[1] + z * t[0] - x * t[2],
    v[2] + w * t[2] + x * t[1] - y * t[0]
  ];
}

/** Intersect a forward ray with a plane; reject parallel, zero-length and behind-camera intersections. */
export function intersectPlane(ray: Ray, origin: Vec3, normal: Vec3): Vec3 | undefined {
  const denominator = dot(ray.direction, normal);

  if (Math.abs(denominator) <= Math.hypot(...ray.direction) * Math.hypot(...normal) * 1e-5) {
    return undefined;
  }

  const distance = dot(subtract(origin, ray.origin), normal) / denominator;
  return distance < 0 ? undefined : add(ray.origin, scale(ray.direction, distance));
}

function dot(a: Vec3, b: Vec3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale(a: Vec3, n: number): Vec3 {
  return [a[0] * n, a[1] * n, a[2] * n];
}
