import { createSignal } from 'solid-js';

/**
 * The one rule of every editor bound to a layer that can change while it is edited (the opacity field and its keypad,
 * the blend picker, the name field):
 *
 * - **Start.** An edit session starts at the first user input (a press, the first keystroke, the first arrow, the
 *   picker or keypad opening) and binds to the layer the editor DISPLAYS at that moment.
 * - **Clean.** While the session is clean (nothing typed or dragged yet), a selection change rebinds the editor to the
 *   layer now displayed, with no write: a clean session holds no target here, so the host reads the displayed layer
 *   until the first change calls {@link EditSession.start}. A session that never gets dirty, such as the blend
 *   picker's open list (its only change is the pick itself), always follows the display, and a pick lands on the
 *   layer shown as it is made.
 * - **Dirty.** Once something is typed or dragged, the session stays bound to its layer until it ends. The editor
 *   keeps showing the draft for that layer, an arrow steps from the draft, and a commit (Enter, blur, OK, a pick, an
 *   arrow step) writes to that layer only. Cancelling (Escape, a press outside, Cancel) writes nothing. Either ends
 *   the session; the next input starts a new one on the layer displayed then.
 * - **Lost.** If the bound layer disappears, the session is discarded: the draft goes, the editor shows the displayed
 *   layer, and nothing is written anywhere. Layers are compared by id, never by name.
 * - **Escape.** Escape inside the editor cancels its session and goes no further (`preventDefault` and
 *   `stopPropagation`), so the LEGO Escape chain of menus, popups and modals does not also run.
 *
 * This holds the session's target (`T`: a layer id, or a captured read and write of its property). A host calls
 * {@link EditSession.start} when the session's first change begins, reads a commit's layer from
 * {@link EditSession.target} (or the displayed layer while it is undefined) unless {@link EditSession.lost}, and calls
 * {@link EditSession.end} when the session is committed or cancelled. `alive` tells whether a target's layer is still
 * in the document; it is read reactively, so `target` and `lost` track it.
 */
export function createEditSession<T>(alive: (target: T) => boolean): EditSession<T> {
  /** What the logic reads, so that it never sees a stale value inside the event that wrote it. */
  let current: { target: T } | undefined;
  /** Only makes the getters reactive to `current`. */
  const [version, setVersion] = createSignal(0);
  let changes = 0;
  const changed = () => setVersion(++changes);

  return {
    get target() {
      version();
      return current && alive(current.target) ? current.target : undefined;
    },
    get lost() {
      version();
      return current !== undefined && !alive(current.target);
    },
    get active() {
      version();
      return current !== undefined;
    },
    start(capture) {
      current = { target: capture() };
      changed();
      return current.target;
    },
    end() {
      current = undefined;
      changed();
    }
  };
}

/** A session of {@link createEditSession}: the target it is bound to while it is dirty. */
export type EditSession<T> = {
  /** The target the session is bound to, while it has one and its layer exists; undefined when clean, ended or lost. */
  readonly target: T | undefined;
  /** Whether a session began and its layer has since gone: nothing may be written for it. */
  readonly lost: boolean;
  /** Whether a session began and has not ended, even when its layer has gone. */
  readonly active: boolean;
  /** Starts a session bound to what `capture` reads now, replacing any earlier one; returns the target. */
  start: (capture: () => T) => T;
  /** Ends the session after a commit or a cancel, so that the next input starts a new one. */
  end: () => void;
};
