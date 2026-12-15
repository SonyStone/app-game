import { createSignal, onCleanup } from 'solid-js';

/** Recognizes complete contact sessions in caller-provided CSS pixels under a Solid owner.
 * Feed only contacts that began on your canvas. Timers dispose with the owner.
 * Navigation may run while recognition is pending; snapshot/restore undo that drift before a shortcut runs.
 * A hold locks navigation until all contacts lift. Movement beyond 10 px permanently rejects recognition.
 */
export function createTouchShortcuts<T = undefined>(options: {
  onTap: (fingers: number) => void;
  /** Receives the original press point, once, after 500 ms alone. */
  onHold: (point: TouchPoint) => void;
  /** Captures the camera before the first contact navigates. */
  snapshot?: () => T;
  /** Restores that snapshot before onTap/onHold. Supply together with snapshot. */
  restore?: (snapshot: T) => void;
}) {
  const [ring, setRing] = createSignal<{ point: TouchPoint; held: boolean }>();
  const contacts = new Map<number, { origin: TouchPoint; point: TouchPoint }>();
  let session: { start: number; fingers: number; moved: boolean; held: boolean; snapshot: T | undefined } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function stopTimer() {
    clearTimeout(timer);
    timer = undefined;
  }

  function move(id: number, point: TouchPoint) {
    const contact = contacts.get(id);
    if (!contact || !session) {
      return;
    }

    contact.point = { ...point };
    if (Math.hypot(point.x - contact.origin.x, point.y - contact.origin.y) > 10) {
      session.moved = true;
      stopTimer();
      setRing(undefined);
    }
  }

  function restore() {
    if (session && options.snapshot && options.restore) {
      options.restore(session.snapshot as T);
    }
  }

  onCleanup(() => {
    stopTimer();
    contacts.clear();
    session = undefined;
  });

  return {
    ring,
    /** False after a recognized hold, even if additional fingers land. */
    canNavigate: () => !session?.held,
    /** Starts or joins a session. Repeated downs for the same ID are ignored. */
    down(id: number, point: TouchPoint) {
      if (contacts.has(id)) {
        return;
      }

      stopTimer();
      setRing(undefined);
      session ??= { start: Date.now(), fingers: 0, moved: false, held: false, snapshot: options.snapshot?.() };
      contacts.set(id, { origin: { ...point }, point: { ...point } });
      session.fingers = Math.max(session.fingers, contacts.size);
      if (session.fingers !== 1 || session.moved || session.held) {
        return;
      }

      setRing({ point: { ...point }, held: false });
      timer = setTimeout(() => {
        timer = undefined;
        if (!session) {
          return;
        }

        session.held = true;
        restore();
        setRing({ point: { ...point }, held: true });
        options.onHold({ ...point });
      }, 500);
    },
    move,
    /** Checks the final position too; reports a tap only after the last finger lifts. */
    up(id: number, point: TouchPoint) {
      if (!contacts.has(id)) {
        return;
      }

      move(id, point);
      contacts.delete(id);
      stopTimer();
      setRing(undefined);
      if (!contacts.size && session) {
        const fingers = session.fingers;
        const tapped = !session.moved && !session.held && fingers >= 2 && Date.now() - session.start <= 350;
        if (tapped) {
          restore();
        }

        session = undefined;
        if (tapped) {
          options.onTap(fingers);
        }
      }
    },
    /** Cancels the entire session, including recognition for any remaining contacts. */
    cancel() {
      stopTimer();
      contacts.clear();
      session = undefined;
      setRing(undefined);
    }
  };
}

/** A position in the coordinate system used by the caller. */
export type TouchPoint = { x: number; y: number };
