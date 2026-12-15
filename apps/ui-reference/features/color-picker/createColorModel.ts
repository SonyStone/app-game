import { createSignal } from 'solid-js';
import {
  hexToRgb,
  hslToRgb,
  hsvToRgb,
  rgbToHex,
  rgbToHsl,
  rgbToHsv,
  type Hsl,
  type Hsv,
  type Rgb
} from './conversions';

/** Linked colour models. Begin a popup session, preview edits, then commit once or cancel to restore its HSV snapshot. */
export function createColorModel(options: {
  /** Initial #rgb or #rrggbb; invalid input throws. */
  initial: string;
  /** Called for live edits and cancellation, before reactive rendering flushes. */
  onInput?: (hex: string) => void;
  /** Called once when an active popup session commits. */
  onCommit?: (hex: string) => void;
}) {
  const initial = hexToRgb(options.initial);

  if (!initial) {
    throw new Error('Expected #rgb or #rrggbb');
  }

  const [hsv, writeHsv] = createSignal(rgbToHsv(initial));
  let snapshot: Hsv | undefined;
  const rgb = () => hsvToRgb(hsv());
  const hex = () => rgbToHex(rgb());
  const hsl = () => ({ ...rgbToHsl(rgb()), h: hsv().h });

  function setHsv(next: Hsv) {
    if (![next.h, next.s, next.v].every(Number.isFinite)) {
      return;
    }

    const value = { h: Math.min(360, Math.max(0, next.h)), s: clamp(next.s), v: clamp(next.v) };
    writeHsv(value);
    options.onInput?.(rgbToHex(hsvToRgb(value)));
  }

  function setRgb(next: Rgb) {
    if (![next.r, next.g, next.b].every(Number.isFinite)) {
      return;
    }

    const value = rgbToHsv({
      r: Math.min(255, Math.max(0, next.r)),
      g: Math.min(255, Math.max(0, next.g)),
      b: Math.min(255, Math.max(0, next.b))
    });
    setHsv({ ...value, h: value.s === 0 || value.v === 0 ? hsv().h : value.h });
  }

  function setHex(text: string) {
    const value = hexToRgb(text);

    if (!value) {
      return false;
    }

    setRgb(value);
    return true;
  }

  function setHsl(value: Hsl) {
    if (![value.h, value.s, value.l].every(Number.isFinite)) {
      return;
    }

    const next = rgbToHsv(hslToRgb(value));
    setHsv({ ...next, h: value.h });
  }

  return {
    hsv,
    rgb,
    hex,
    hsl,
    setHsv,
    setRgb,
    setHex,
    setHsl,
    begin() {
      snapshot ??= { ...hsv() };
    },
    commit() {
      if (snapshot) {
        snapshot = undefined;
        options.onCommit?.(hex());
      }
    },
    cancel() {
      if (snapshot) {
        const original = snapshot;
        snapshot = undefined;
        setHsv(original);
      }
    }
  };
}

function clamp(value: number) {
  return Math.min(1, Math.max(0, value));
}
