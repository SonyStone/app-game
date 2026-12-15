import { createSignal } from 'solid-js';
import { hsvToHex, reconcileHsv, type Hsv } from './hsv';
import { hexToWheel, wheelToHex, type WheelColor } from './oklch';
import { hueAt, svFromPoint, triangleRadius, type Point } from './triangleGeometry';
import { clampToPolygon, fromDisk, insertMaskCorner, moveMaskCorner, removeMaskCorner, toDisk } from './wheelGeometry';

/** Owned picker state. Live colour edits call onChange; release/keyboard completion calls settle once. */
export function createColorWheel(options: {
  /** Lowercase #rrggbb controlled colour. Matching hex retains precise HSV coordinates, including greys. */
  color: () => string;
  onChange: (hex: string) => void;
  onSettle: () => void;
}) {
  const [mode, setMode] = createSignal<'triangle' | 'disk'>('triangle');
  const [hsv, setHsv] = createSignal<Hsv>((previous) => reconcileHsv(options.color(), previous));
  const [wheel, setWheel] = createSignal<WheelColor>((previous) =>
    previous && wheelToHex(previous) === options.color() ? previous : hexToWheel(options.color(), previous)
  );
  const [mask, setMask] = createSignal<Point[]>([
    toDisk({ h: 0, s: 0.85 }),
    toDisk({ h: 120, s: 0.85 }),
    toDisk({ h: 240, s: 0.85 })
  ]);
  const [requested, setRequested] = createSignal<Point>();
  const editHsv = (next: Hsv) => {
    setHsv(next);
    options.onChange(hsvToHex(next));
  };
  const pickDisk = (point: Point) => {
    setRequested(point);
    const next = fromDisk(clampToPolygon(point, mask()));
    const h = next.s < 1e-8 ? wheel().h : next.h;
    const color = { ...wheel(), ...next, h };
    setWheel(color);
    options.onChange(wheelToHex(color));
  };

  return {
    mode,
    setMode,
    hsv,
    wheel,
    mask,
    requested,
    settle: options.onSettle,
    pickRing: (point: Point) => editHsv({ ...hsv(), h: hueAt(point) }),
    pickTriangle: (point: Point) => editHsv({ ...hsv(), ...svFromPoint(point, hsv().h, triangleRadius) }),
    pickDisk,
    moveCorner: (index: number, point: Point) => setMask(moveMaskCorner(mask(), index, point)),
    insertCorner: (index: number, point: Point) => setMask(insertMaskCorner(mask(), index, point)),
    removeCorner: (index: number) => setMask(removeMaskCorner(mask(), index)),
    /** Left/right changes hue on the ring, saturation in the triangle; up/down changes value there. */
    step(part: 'ring' | 'triangle' | 'disk', key: string, shift = false) {
      const direction = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 }[key];
      if (direction === undefined || (part === 'ring' && key !== 'ArrowLeft' && key !== 'ArrowRight')) {
        return false;
      }

      const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
      const delta = direction * (shift ? 10 : 1);
      const clamp = (value: number) => Math.max(0, Math.min(1, value));
      if (part === 'disk') {
        pickDisk(
          toDisk({
            h: (wheel().h + (horizontal ? delta : 0) + 360) % 360,
            s: clamp(wheel().s + (horizontal ? 0 : delta / 100))
          })
        );
      } else if (part === 'ring') {
        editHsv({ ...hsv(), h: (hsv().h + delta + 360) % 360 });
      } else {
        editHsv({
          ...hsv(),
          s: clamp(hsv().s + (horizontal ? delta / 100 : 0)),
          v: clamp(hsv().v + (horizontal ? 0 : delta / 100))
        });
      }

      return true;
    }
  };
}
