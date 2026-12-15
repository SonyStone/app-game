import {
  createSyntheticPointer,
  syntheticPointerIds,
  type Modifiers,
  type Point,
  type PointerButton,
  type PointerKind
} from './syntheticPointer';

/**
 * A scripted interaction with a feature's demo, written as an async function, as a person would show the feature:
 * move to the trigger, press it, wait for the motion, drag something. The same script animates the preview tile,
 * plays on the feature page and makes the storyboard, where every `frame` becomes a picture with its caption.
 *
 * ```ts
 * story: async (play) => {
 *   await play.frame('Closed: the content fills the screen');
 *   await play.click('trigger');
 *   await play.wait(700);
 *   await play.frame('Open: the content steps back, the panel is uncovered');
 * }
 * ```
 */
export type Story = (play: StoryPlay) => Promise<void>;

/** Commands a story gives; each one resolves once it is done and rejects when the story is stopped. */
export type StoryPlay = {
  /**
   * Holds the moment for a storyboard picture captioned `caption`; it takes no time in a preview. The picture records
   * when it was taken, so a few frames a hundred milliseconds apart show a transition's course.
   */
  frame(caption: string): Promise<void>;
  wait(ms: number): Promise<void>;
  /**
   * Changes what drives the demo from here on; `mouse` by default. A pen with `hover` moves above the screen between
   * presses, reporting where it is with no buttons, as a tablet with hover does; without it, a pen appears where it
   * lands, like a finger.
   */
  use(kind: PointerKind, options?: { hover?: boolean }): void;
  /**
   * Holds these modifier keys from now on, releasing any held key not listed: `keys('Shift')` before a click is a
   * Shift-click, `keys()` lets go. The keys go out as `keydown`/`keyup` and on every pointer event's flags, and the
   * drawn pointer shows them.
   */
  keys(...held: ModifierKey[]): void;
  /**
   * Presses and releases a key, such as `Escape`, `Enter` or `ArrowDown`, with the held modifiers. The story cannot
   * focus the demo, so the key goes out from the demo's element under the pointer, or the stage, and bubbles to the
   * window: a demo that listens for keys on its root or on the window hears it.
   */
  press(key: string): Promise<void>;
  /**
   * Types `text` one character at a time into the text field under the pointer (an `input` or `textarea`; click it
   * first), at the place under the pointer: each character sends `keydown`, inserts itself at the field's selection with an `input` event, as a
   * person's typing does, and sends `keyup`. The story cannot focus the field, so the caret does not show.
   */
  type(text: string, options?: { delayMs?: number }): Promise<void>;
  /**
   * Sets the pressure a pen or finger presses with from now on, from 0 to 1; 0.5 by default. Set it between moves of a
   * drag to vary a stroke.
   */
  pressure(value: number): void;
  moveTo(target: StoryTarget, options?: { durationMs?: number }): Promise<void>;
  /** Moves to `target` if given, then presses and releases. */
  click(target?: StoryTarget, options?: PressOptions): Promise<void>;
  /** Presses where the pointer is, moves to `target` and releases there. */
  drag(to: StoryTarget, options?: { durationMs?: number; from?: StoryTarget } & PressOptions): Promise<void>;
  down(options?: PressOptions): void;
  up(): void;
  /**
   * Two fingers press around `target` (the stage's centre by default), `spread` pixels apart (a third of the stage's
   * smaller side by default), and move together: the gap grows by `scale`, the pair turns by `rotate` degrees and
   * their midpoint moves by `pan` pixels; then both lift. It does not move the story's own pointer.
   */
  pinch(
    target?: StoryTarget,
    options?: { scale?: number; rotate?: number; pan?: Point; spread?: number; durationMs?: number }
  ): Promise<void>;
  /** `fingers` fingers tap together at `target`, side by side, as a two-finger tap for undo does. */
  multiTap(fingers: number, target?: StoryTarget): Promise<void>;
  /**
   * Turns the mouse wheel where the pointer is: `deltaY` pixels in all (negative scrolls up, or zooms in where the
   * wheel zooms), sent as `steps` wheel events 16 ms apart. What a demo does not prevent scrolls the nearest scrollable
   * box, as a real wheel does. Held `keys('Control')` makes it a trackpad pinch, as browsers report one.
   */
  wheel(deltaY: number, options?: { deltaX?: number; steps?: number }): Promise<void>;
};

/** The modifier keys a story can hold, by their `KeyboardEvent.key`. */
export type ModifierKey = 'Shift' | 'Control' | 'Alt' | 'Meta';

/** How a press is made: `secondary` is a mouse's right button or a pen's barrel button. */
export type PressOptions = { button?: 'primary' | 'secondary' };

/**
 * Where a story points: the demo's element marked `data-part` with this name (its centre), a share of its box with
 * `x` and `y` from 0 to 1 and `nth` among parts of that name, or a point in shares of the whole stage.
 */
export type StoryTarget = string | { part: string; x?: number; y?: number; nth?: number } | { x: number; y: number };

/**
 * Plays `story` on the demo inside `stage`, until it ends or `signal` aborts, which rejects with the abort reason.
 * `onCursor` receives where to draw the pointer, in the stage's pixels; `onFrame` is awaited at every frame, so a
 * storyboard can take a picture before the story goes on. The time spent in `onFrame` does not count in the frames'
 * timing.
 */
export async function playStory(
  story: Story,
  options: {
    stage: HTMLElement;
    signal: AbortSignal;
    onCursor: (cursor: StoryCursor | undefined) => void;
    onFrame?: (caption: string, timing: FrameTiming) => Promise<void> | void;
  }
) {
  const { stage, signal, onCursor } = options;
  const startedAt = performance.now();
  /** Time spent inside `onFrame`, which the story's clock leaves out. */
  let heldMs = 0;
  const now = () => performance.now() - startedAt - heldMs;
  let lastAction: { action: string; endedAt: number } | undefined;
  /** What the pointer last moved to, in words, for a click that names no target. */
  let pointedAt = 'the stage';
  /** Runs a pointer action and remembers it, with when it ended, for the frames after it. */
  const act = async (action: string, run: () => Promise<void> | void) => {
    await run();
    lastAction = { action, endedAt: now() };
  };
  let kind: PointerKind = 'mouse';
  let hovers = false;
  let held: readonly ModifierKey[] = [];
  let pressure = 0.5;
  const modifiers = (): Modifiers => ({
    shiftKey: held.includes('Shift'),
    ctrlKey: held.includes('Control'),
    altKey: held.includes('Alt'),
    metaKey: held.includes('Meta')
  });
  const newPointer = () =>
    createSyntheticPointer({ stage, kind, pointerId: nextPointerId(), hovers, modifiers, pressure: () => pressure });
  let pointer = newPointer();
  let at: Point | undefined;
  let pressed = false;

  const origin = () => stage.getBoundingClientRect();
  const toViewport = (point: Point) => ({ x: origin().left + point.x, y: origin().top + point.y });
  const show = () => onCursor(at && { ...at, kind, pressed, keys: held });
  /** Sends `keydown` or `keyup` for `key` from the stage, so it reaches listeners on the window too. */
  const sendKey = (type: 'keydown' | 'keyup', key: ModifierKey) => {
    stage.dispatchEvent(
      new KeyboardEvent(type, { key, code: keyCodes[key], bubbles: true, cancelable: true, ...modifiers() })
    );
  };
  /** Presses and moves synthetic fingers for a gesture of several, drawing them, and lifts them at the end. */
  const withFingers = async (count: number, gesture: (fingers: Finger[]) => Promise<void>) => {
    const fingers = Array.from({ length: count }, (_, index) => {
      const finger = createSyntheticPointer({
        stage,
        kind: 'touch',
        pointerId: nextPointerId(),
        isPrimary: index === 0,
        clicks: false,
        modifiers
      });
      return {
        point: { x: 0, y: 0 },
        down(point: Point) {
          this.point = point;
          finger.down(toViewport(point));
        },
        move(point: Point) {
          this.point = point;
          finger.move(toViewport(point));
        },
        up() {
          finger.up(toViewport(this.point));
        },
        dispose: () => finger.dispose()
      };
    });
    const draw = () => {
      const [first, ...others] = fingers;
      onCursor({ ...first!.point, kind: 'touch', pressed: true, keys: held, others: others.map((f) => f.point) });
    };
    try {
      await gesture(fingers.map((finger) => Object.assign(finger, { draw })));
    } finally {
      fingers.forEach((finger) => finger.dispose());
      show();
    }
  };
  /** Where `target` is in the stage's pixels; a part not there yet, such as one still loading, gets a few seconds. */
  const resolve = async (target: StoryTarget): Promise<Point> => {
    const box = origin();
    if (typeof target !== 'string' && !('part' in target)) {
      return { x: target.x * box.width, y: target.y * box.height };
    }

    const { part, x = 0.5, y = 0.5, nth = 0 } = typeof target === 'string' ? { part: target } : target;
    const element = await waitFor(() => stage.querySelectorAll(`[data-part="${part}"]`)[nth], signal);
    if (!element) {
      throw new Error(`The demo has no part "${part}"${nth ? ` #${nth}` : ''}.`);
    }

    const rect = element.getBoundingClientRect();
    return { x: rect.left - box.left + rect.width * x, y: rect.top - box.top + rect.height * y };
  };

  const play: StoryPlay = {
    async frame(caption) {
      signal.throwIfAborted();
      const atMs = Math.round(now());
      const after = lastAction && { action: lastAction.action, ms: Math.round(atMs - lastAction.endedAt) };
      const heldFrom = performance.now();
      await options.onFrame?.(caption, { atMs, after });
      heldMs += performance.now() - heldFrom;
    },
    wait: (ms) => delay(ms, signal),
    use(next, useOptions) {
      pointer.dispose();
      kind = next;
      hovers = kind === 'pen' && (useOptions?.hover ?? false);
      pointer = newPointer();
      at = kind === 'mouse' ? at : undefined;
      show();
    },
    async press(key) {
      signal.throwIfAborted();
      const point = at && toViewport(at);
      const under =
        point &&
        document.elementsFromPoint(point.x, point.y).find((element) => stage.contains(element) && element !== stage);
      const target = under ?? stage.firstElementChild ?? stage;
      const init = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true };
      await act(`press ${key}`, async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { ...init, ...modifiers() }));
        await delay(80, signal);
        target.dispatchEvent(new KeyboardEvent('keyup', { ...init, ...modifiers() }));
      });
    },
    async type(text, typeOptions) {
      const point = at && toViewport(at);
      const field = point && document.elementsFromPoint(point.x, point.y).find(isTextField);
      if (!field || !stage.contains(field)) {
        throw new Error('play.type needs the pointer over a text field of the demo.');
      }

      // A click that cannot focus leaves the caret where it was; a person's click puts it under the pointer.
      if (document.activeElement !== field) {
        const caret = document.caretPositionFromPoint?.(point.x, point.y);
        const offset = caret?.offsetNode === field ? caret.offset : field.value.length;
        field.setSelectionRange(offset, offset);
      }

      await act(`type “${text}”`, async () => {
        for (const character of text) {
          const init = { key: character, bubbles: true, cancelable: true, ...modifiers() };
          if (field.dispatchEvent(new KeyboardEvent('keydown', init))) {
            const start = field.selectionStart ?? field.value.length;
            field.setRangeText(character, start, field.selectionEnd ?? start, 'end');
            field.dispatchEvent(new InputEvent('input', { data: character, inputType: 'insertText', bubbles: true }));
          }

          field.dispatchEvent(new KeyboardEvent('keyup', init));
          await delay(typeOptions?.delayMs ?? 70, signal);
        }
      });
    },
    pressure(value) {
      pressure = Math.min(1, Math.max(0, value));
    },
    keys(...next) {
      signal.throwIfAborted();
      for (const key of held.filter((key) => !next.includes(key))) {
        held = held.filter((other) => other !== key);
        sendKey('keyup', key);
      }

      for (const key of next.filter((key) => !held.includes(key))) {
        held = [...held, key];
        sendKey('keydown', key);
      }

      show();
    },
    async moveTo(target, moveOptions) {
      const to = await resolve(target);
      pointedAt = describe(target);
      const from = at ?? (kind === 'mouse' ? restingPoint(origin()) : to);
      const distance = Math.hypot(to.x - from.x, to.y - from.y);
      const durationMs = moveOptions?.durationMs ?? Math.min(1000, Math.max(380, 300 + distance * 1.4));
      // A slight arc, as a hand moves, bending to the same side on every move.
      const bend = { x: (from.x + to.x) / 2 - (to.y - from.y) * 0.12, y: (from.y + to.y) / 2 + (to.x - from.x) * 0.12 };
      // A finger or pen above the screen has no position the page can see; it lands where it presses next.
      if (kind !== 'mouse' && !hovers && !pressed) {
        at = to;
        show();
        return;
      }

      await animate(durationMs, signal, (t) => {
        const eased = easeInOutCubic(t);
        at = quadratic(from, bend, to, eased);
        show();
        pointer.move(toViewport(at));
      });
    },
    async click(target, clickOptions) {
      if (target !== undefined) {
        await play.moveTo(target);
      }

      await act(`${verbOf(kind, 'click', clickOptions)} ${pointedAt}`, async () => {
        play.down(clickOptions);
        await delay(kind === 'mouse' ? 110 : 90, signal);
        play.up();
      });
    },
    async drag(to, dragOptions) {
      if (dragOptions?.from !== undefined) {
        await play.moveTo(dragOptions.from);
      }

      await act(`${verbOf(kind, 'drag', dragOptions)} to ${describe(to)}`, async () => {
        play.down(dragOptions);
        await delay(140, signal);
        await play.moveTo(to, { durationMs: dragOptions?.durationMs ?? 900 });
        await delay(120, signal);
        play.up();
      });
    },
    down(downOptions) {
      signal.throwIfAborted();
      at ??= restingPoint(origin());
      pressed = true;
      show();
      pointer.down(toViewport(at), buttonOf(downOptions));
      lastAction = { action: `${verbOf(kind, 'press', downOptions)} on ${pointedAt}`, endedAt: now() };
    },
    up() {
      signal.throwIfAborted();
      pressed = false;
      show();
      pointer.up(toViewport(at ?? restingPoint(origin())));
      lastAction = { action: `release over ${pointedAt}`, endedAt: now() };
      if (kind !== 'mouse' && !hovers) {
        at = undefined;
        show();
      }
    },
    async pinch(target = { x: 0.5, y: 0.5 }, pinchOptions = {}) {
      const centre = await resolve(target);
      const box = origin();
      const { scale = 1.6, rotate = 0, pan = { x: 0, y: 0 }, durationMs = 900 } = pinchOptions;
      const spread = pinchOptions.spread ?? Math.min(box.width, box.height) / 3;
      /** Where the two fingers are at progress `t`. */
      const place = (t: number) => {
        const half = (spread * (1 + (scale - 1) * t)) / 2;
        const angle = (rotate * t * Math.PI) / 180;
        const middle = { x: centre.x + pan.x * t, y: centre.y + pan.y * t };
        const offset = { x: Math.cos(angle) * half, y: Math.sin(angle) * half };
        return [
          { x: middle.x - offset.x, y: middle.y - offset.y },
          { x: middle.x + offset.x, y: middle.y + offset.y }
        ];
      };
      const zoom = scale >= 1 ? 'spread' : 'pinch';
      await act(`two-finger ${zoom} on ${describe(target)}`, () =>
        withFingers(2, async (fingers) => {
          const start = place(0);
          fingers.forEach((finger, index) => finger.down(start[index]!));
          fingers[0]!.draw();
          await delay(120, signal);
          await animate(durationMs, signal, (t) => {
            const points = place(easeInOutCubic(t));
            fingers.forEach((finger, index) => finger.move(points[index]!));
            fingers[0]!.draw();
          });
          await delay(100, signal);
          fingers.forEach((finger) => finger.up());
        })
      );
    },
    async wheel(deltaY, wheelOptions = {}) {
      const { deltaX = 0, steps = 6 } = wheelOptions;
      at ??= restingPoint(origin());
      await act(`wheel ${deltaY < 0 ? 'up' : 'down'} over ${pointedAt}`, async () => {
        for (let step = 0; step < steps; step += 1) {
          pointer.wheel(toViewport(at!), { x: deltaX / steps, y: deltaY / steps });
          await delay(16, signal);
        }
      });
    },
    async multiTap(count, target = { x: 0.5, y: 0.5 }) {
      const centre = await resolve(target);
      const gap = 30;
      await act(`${count}-finger tap on ${describe(target)}`, () =>
        withFingers(count, async (fingers) => {
          fingers.forEach((finger, index) =>
            finger.down({ x: centre.x + (index - (count - 1) / 2) * gap, y: centre.y + (index % 2) * 8 })
          );
          fingers[0]!.draw();
          await delay(90, signal);
          fingers.forEach((finger) => finger.up());
        })
      );
    }
  };

  try {
    await story(play);
  } finally {
    if (pressed && at) {
      pointer.up(toViewport(at));
    }

    pointer.dispose();
    for (const key of held) {
      sendKey('keyup', key);
    }
  }
}

/** One of several fingers of a gesture, which draws all of them. */
type Finger = {
  point: Point;
  down(point: Point): void;
  move(point: Point): void;
  up(): void;
  draw(): void;
};

const keyCodes: Record<ModifierKey, string> = {
  Shift: 'ShiftLeft',
  Control: 'ControlLeft',
  Alt: 'AltLeft',
  Meta: 'MetaLeft'
};

/** Whether `element` takes typed text. */
function isTextField(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && /^(text|search|url|email|)$/.test(element.type))
  );
}

/** The `PointerEvent.button` of a press made with `options`. */
function buttonOf(options: PressOptions | undefined): PointerButton {
  return options?.button === 'secondary' ? 2 : 0;
}

/**
 * When a storyboard frame was taken: milliseconds since the story began and, if the pointer has acted, how long after
 * its last click or drag, such as `{ action: 'click trigger', ms: 250 }`.
 */
export type FrameTiming = { atMs: number; after?: { action: string; ms: number } };

/** The words for an action by `kind` of pointer: a mouse clicks, a finger or pen taps; a pen's barrel button is named. */
function verbOf(kind: PointerKind, action: 'click' | 'drag' | 'press', options?: PressOptions) {
  const secondary = options?.button === 'secondary';
  if (kind === 'mouse') {
    return secondary ? `right-${action}` : action;
  }

  const verb = action === 'click' ? 'tap' : action === 'press' ? 'down' : 'drag';
  return `${kind}${secondary ? ' barrel-button' : ''} ${verb}`;
}

/** `target` in words for a frame's timing: a part's name, or where in the stage. */
function describe(target: StoryTarget) {
  if (typeof target === 'string') {
    return target;
  }

  if ('part' in target) {
    return `${target.part}${target.nth ? ` #${target.nth + 1}` : ''}`;
  }

  return `the point (${target.x.toFixed(2)}, ${target.y.toFixed(2)}) of the stage`;
}

/**
 * What the stage draws for the pointer: where it is in the stage's pixels, its kind, whether it is pressed, the
 * modifier keys held and, during a gesture of several fingers, where the other fingers are.
 */
export type StoryCursor = Point & {
  kind: PointerKind;
  pressed: boolean;
  keys?: readonly ModifierKey[];
  others?: readonly Point[];
};

/** Where a mouse rests before a story's first move: low on the right, out of the way of most demos. */
function restingPoint(box: DOMRect): Point {
  return { x: box.width * 0.78, y: box.height * 0.86 };
}

let pointerCount = 0;

/** A fresh synthetic pointer id, so a new story never inherits an old one's capture. */
function nextPointerId() {
  pointerCount = (pointerCount + 1) % (syntheticPointerIds.last - syntheticPointerIds.first);
  return syntheticPointerIds.first + pointerCount;
}

/** Resolves after `ms`, or rejects when `signal` aborts. */
export function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** Polls `find` on every animation frame for up to three seconds; resolves with what it found or `undefined`. */
async function waitFor<T>(find: () => T | undefined, signal: AbortSignal) {
  const until = performance.now() + 3000;
  let found = find();
  while (!found && performance.now() < until) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    signal.throwIfAborted();
    found = find();
  }

  return found;
}

/** Calls `step` with progress from 0 to 1 on every animation frame for `durationMs`. */
function animate(durationMs: number, signal: AbortSignal, step: (t: number) => void) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      step(t);
      if (t < 1) {
        frame = requestAnimationFrame(tick);
      } else {
        signal.removeEventListener('abort', stop);
        resolve();
      }
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      reject(signal.reason);
    };
    signal.addEventListener('abort', stop, { once: true });
    frame = requestAnimationFrame(tick);
  });
}

function easeInOutCubic(t: number) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function quadratic(from: Point, control: Point, to: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * from.x + 2 * u * t * control.x + t * t * to.x,
    y: u * u * from.y + 2 * u * t * control.y + t * t * to.y
  };
}
