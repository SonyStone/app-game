import { onCleanup } from 'solid-js';
import type { Point } from './placement';
import { scrubAxis } from './scrub';

/** The gesture locks to carrying before the hold, or to one scrub axis after it. */
export type FanGesture = 'pending' | 'carry' | 'adjust' | 'size' | 'opacity';

/**
 * Headless single-pointer tap/drag/hold arbitration, extracted from Paint's Pebble.
 * Moves over 10 px before 380 ms carry; a still hold arms scrubbing, with an 8 px axis lock.
 * Coordinates must share a local space. Cancel ends without tapping. Create within a Solid owner;
 * disposal clears the timer without notifying callbacks. The caller owns DOM capture and placement.
 */
export function createFanGesture(options: {
  tap: () => void;
  change: (gesture: FanGesture | undefined) => void;
  carry: (offset: Point) => void;
  scrub: (axis: 'size' | 'opacity', offset: Point, start: Point) => void;
  finish?: (cancelled: boolean) => void;
}) {
  let active: { id: number; start: Point; mode: FanGesture } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => clearTimeout(timer);
  onCleanup(() => {
    stop();
    active = undefined;
  });

  return {
    /** Rejects a second pointer until the first ends. */
    down(id: number, point: Point) {
      if (active) {
        return false;
      }

      const press = { id, start: point, mode: 'pending' as FanGesture };
      active = press;
      options.change('pending');
      timer = setTimeout(() => {
        press.mode = 'adjust';
        options.change('adjust');
      }, 380);
      return true;
    },
    move(id: number, point: Point) {
      const press = active;
      if (!press || press.id !== id) {
        return;
      }

      const offset = { x: point.x - press.start.x, y: point.y - press.start.y };
      if (press.mode === 'pending' && Math.hypot(offset.x, offset.y) > 10) {
        stop();
        press.mode = 'carry';
        options.change('carry');
      } else if (press.mode === 'adjust') {
        const axis = scrubAxis(offset, 8);
        if (axis) {
          press.mode = axis;
          options.change(axis);
        }
      }

      if (press.mode === 'carry') {
        options.carry(offset);
      } else if (press.mode === 'size' || press.mode === 'opacity') {
        options.scrub(press.mode, offset, press.start);
      }
    },
    up(id: number, cancelled = false) {
      if (!active || active.id !== id) {
        return;
      }

      const tap = active.mode === 'pending' && !cancelled;
      stop();
      active = undefined;
      options.change(undefined);
      options.finish?.(cancelled);
      if (tap) {
        options.tap();
      }
    }
  };
}
