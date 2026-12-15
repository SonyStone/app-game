import { createSignal } from 'solid-js';

/** A position in document units, or CSS pixels when passed as a screen position. */
export type DraftPoint = Readonly<{ x: number; y: number }>;

/** Coordinate conversion and the single commit made by a completed polygon. */
export type PolygonDraftOptions = {
  /** Convert document points to current screen coordinates, including zoom and pan. */
  toScreen: (point: DraftPoint) => DraftPoint;
  /** Receives at least three corners, without a repeated closing corner. */
  onFinish: (points: readonly DraftPoint[]) => void;
};

/**
 * Owns an open polygon. Feed primary presses, pointer moves and locally scoped keys.
 * Closing uses 12 CSS px; double-click uses strictly less than 350 ms and 6 CSS px.
 * Finishing an undersized draft discards it. No DOM listeners or timers are installed.
 */
export function createPolygonDraft(options: PolygonDraftOptions) {
  const [points, setPoints] = createSignal<readonly DraftPoint[]>([]);
  const [cursor, setCursor] = createSignal<DraftPoint>();
  let lastPress: { at: DraftPoint; time: number } | undefined;

  /** Add a corner or finish. closeAtPointer commits this press atomically for Ctrl/Command-click. */
  function press(world: DraftPoint, screen: DraftPoint, time = performance.now(), closeAtPointer = false) {
    const current = points();
    const doubleClick = lastPress && time - lastPress.time < 350 && distance(screen, lastPress.at) < 6;
    lastPress = { at: { ...screen }, time };
    setCursor({ ...world });

    if (doubleClick || (current.length >= 3 && distance(screen, options.toScreen(current[0]!)) <= 12)) {
      finish();
      return;
    }

    if (closeAtPointer) {
      const completed = [...current, { ...world }];
      cancel();

      if (completed.length >= 3) {
        options.onFinish(completed);
      }

      return;
    }

    setPoints([...current, { ...world }]);
  }

  /** Clear the draft before committing; fewer than three corners produce no commit. */
  function finish() {
    const current = points();
    cancel();

    if (current.length >= 3) {
      options.onFinish(current);
    }
  }

  /** Discard the draft and click history; the next press always starts a new shape. */
  function cancel() {
    lastPress = undefined;
    setPoints([]);
    setCursor(undefined);
  }

  /** Return true only for keys owned by an existing draft; callers then prevent and stop the event. */
  function key(key: string) {
    if (points().length === 0) {
      return false;
    }

    switch (key) {
      case 'Enter':
        finish();
        return true;
      case 'Escape':
        cancel();
        return true;
      case 'Backspace':
      case 'Delete':
        lastPress = undefined;
        setPoints(points().slice(0, -1));
        return true;
      default:
        return false;
    }
  }

  return {
    points,
    cursor,
    /** The closed preview ring uses the pointer as a tentative final vertex, without mutating corners. */
    preview: () => (cursor() && points().length ? [...points(), cursor()!] : points()),
    press,
    finish,
    cancel,
    key,
    /** Update the rubber-band endpoint in document coordinates. */
    move: (point: DraftPoint) => setCursor({ ...point })
  };
}

function distance(a: DraftPoint, b: DraftPoint) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
