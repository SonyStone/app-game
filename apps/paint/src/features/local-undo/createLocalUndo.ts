import type { Point } from '@app-game/paint-core/camera';
import type { CanvasContact } from '@app-game/paint-core/input';
import type { EditReceipt, PaintCommand } from '@app-game/paint-core/protocol';
import type { StrokePoint } from '@app-game/paint-core/selectionMask';
import type { Result } from 'neverthrow';
import { createEffect, getOwner, isDisposed, onCleanup } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { createStoredSettings } from '../../shared/createStoredSettings';
import type { PaintError } from '../../shared/errors';
import { localUndoEdit, type LocalUndoCommand, type LocalUndoReply } from './localUndoEdit';
import { jsonSetting, settingsKeys } from '../../shared/settings/settingsStore';

/**
 * The UI half of the local undo, whose engine half is `localUndoEdit` in the drawing engine's recipe: its settings,
 * remembered on this device, one session at a time, and the canvas contact that marks the region in the chosen
 * mode. A pen or mouse paints the region with the mask brush (pressure sets the size), outlines it with the lasso, or
 * taps strokes away; touch keeps navigating. Shift adds a lasso outline, Alt subtracts one or erases with the brush.
 *
 * Commands run one at a time in sending order. Brush dabs reach the engine at most once a frame and once more on
 * release, and depth changes send only the latest, while the gesture itself draws at once. The session ends with
 * `apply`, which keeps the result as one undo step, or `cancel`; choosing another tool applies, and anything else
 * that changes the document, Redo and a stroke of the pen's eraser end included, ends it without changes, as the
 * engine then drops the preview. Must be created within a Solid owner; replies after disposal are dropped.
 */
export function createLocalUndo(options: {
  /** Makes queued Apply and Cancel requests visible to the session's edit gate. */
  trackFinish?: <T>(pending: Promise<T>) => Promise<T>;
  /** The local undo tool is active. */
  active: () => boolean;
  /** Binds a new preview before its receipt can arrive, then resolves the edit reply. */
  run: (
    command: Extract<PaintCommand, { type: 'edit' }>,
    onPreviewAccepted: (opId: number) => void
  ) => Promise<Result<unknown, PaintError> & { previewOpId?: number }>;
  /** Whether a session can start or continue: the engine accepts edits and no stroke or other edit runs. */
  canStart: () => boolean;
  /** Observes completed engine operations, including same-revision preview rollbacks. */
  onReceipt: (listener: (receipt: EditReceipt) => void) => () => void;
  /** Identifies the engine instance, since operation IDs start over on replacement. */
  engineSession: () => EngineSession;
  onError: (error: PaintError) => void;
}) {
  const owner = getOwner()!;
  const stored = createStoredSettings<LocalUndoSettings>(entry);
  const { settings, current: currentSettings } = stored;
  const view = createTransactionalStore<{
    depth: number;
    shown: LocalUndoReply | undefined;
    gesture: LocalUndoGesture | undefined;
    session: UndoSession | undefined;
  }>({ depth: 1, shown: undefined, gesture: undefined, session: undefined }, { shallow: true });
  /** Commands in sending order; each starts after the previous one's reply. */
  let chain: Promise<unknown> = Promise.resolve();
  /** The session that owns or is opening a preview, even if Apply or Cancel has already hidden its UI. */
  let runningSession: UndoSession | undefined;
  /** The brush stroke in progress: dabs not sent yet, the last one sent, whether it erases and has ended. */
  let brushing: { points: StrokePoint[]; pending: StrokePoint[]; last?: StrokePoint; erase: boolean; ended?: boolean } | undefined;
  let lassoing: { points: Point[]; mode: 'replace' | 'add' | 'subtract' } | undefined;
  /** A brush command is waiting for its reply. */
  let sending = false;
  let frame: number | undefined;

  // Choosing another tool applies the session.
  createEffect(options.active, (active) => {
    if (!active) {
      void apply();
    }
  });
  createEffect(options.engineSession, (engine) => {
    if (runningSession && runningSession.engine !== engine) {
      interrupt(runningSession);
    }

    const current = view.peek((s) => s.session);
    if (current && current.engine !== engine) {
      interrupt(current);
    }
  });
  const unsubscribe = options.onReceipt(receiveReceipt);
  onCleanup(() => {
    unsubscribe();
    if (frame !== undefined) {
      cancelAnimationFrame(frame);
    }
  });

  return {
    settings,
    /** Changes the settings and remembers them; a mode that works differently applies the session first. */
    update(patch: Partial<LocalUndoSettings>, requestId?: string) {
      const previous = currentSettings();
      const changedKind = kindOf(patch.mode ?? previous.mode) !== kindOf(previous.mode);
      const applied = changedKind ? apply(requestId) : undefined;
      stored.update(patch);
      return applied;
    },
    /** How many touching steps back a marked region returns; 1 for each new session. */
    depth: () => view.read((s) => s.depth),
    /** Shows the region as it was before the `next`-th newest step that touched it. */
    setDepth(next: number) {
      const current = view.transact((s) => {
        s.depth = next;
        return s.session;
      });
      if (!current || kindOf(currentSettings().mode) !== 'region') {
        return;
      }

      const waiting = current.queuedDepth !== undefined;
      current.queuedDepth = next;
      if (!waiting) {
        enqueue(current, () => {
          const latest = current.queuedDepth!;
          current.queuedDepth = undefined;
          return { type: 'depth', depth: latest };
        });
      }
    },
    /** A session is open. */
    open: () => view.read((s) => s.session !== undefined),
    /** Like `open`, including a session started or closed earlier in the current turn. */
    isOpen: () => view.peek((s) => s.session !== undefined),
    /** What the open session shows: its depth or removed steps and its outline, once the engine replied. */
    shown: () => view.read((s) => s.shown),
    /** The brush stroke or lasso outline being drawn, in document pixels. */
    gesture: () => view.read((s) => s.gesture),
    apply,
    cancel,
    /** Cancels Local Undo and returns the engine reply to the operation dispatcher. */
    cancelAndWait: (requestId?: string) => finish('cancel', requestId),
    /** Canvas contact handler of the active tool; see the factory's description. */
    canvasAction: {
      enabled: (event: Pick<PointerEvent, 'pointerType'>) => options.active() && event.pointerType !== 'touch',
      run(point: Point, contact: CanvasContact) {
        if (!options.canStart()) {
          return;
        }

        const { mode, area } = currentSettings();
        if (mode === 'tap') {
          mark({ type: 'tap', point });
          return;
        }

        if (mode === 'lasso') {
          // Modifier keys override the area setting.
          const chosen = contact.shiftKey ? 'add' : contact.altKey ? 'remove' : area;
          const combine = chosen === 'add' ? 'add' : chosen === 'remove' ? 'subtract' : 'replace';
          lassoing = { points: [point], mode: combine };
          setGesture(trail(lassoing.points, { kind: 'lasso', mode: combine }));
          return;
        }

        const erase = !contact.shiftKey && (contact.altKey || area === 'remove');
        const first = dab(point, contact);
        brushing = { points: [first], pending: [first], erase };
        setGesture(trail(brushing.points, { kind: 'brush', erase }));
        scheduleBrush();
      },
      move(point: Point, contact: CanvasContact) {
        if (lassoing) {
          lassoing.points.push(point);
          setGesture(trail(lassoing.points, { kind: 'lasso', mode: lassoing.mode }));
        } else if (brushing && !brushing.ended) {
          const next = dab(point, contact);
          brushing.pending.push(next);
          brushing.points.push(next);
          setGesture(trail(brushing.points, { kind: 'brush', erase: brushing.erase }));
          scheduleBrush();
        }
      },
      end(cancelled: boolean) {
        const lasso = lassoing;
        lassoing = undefined;
        setGesture(undefined);
        if (lasso && !cancelled && lasso.points.length >= 3 && options.canStart()) {
          mark({ type: 'lasso', points: lasso.points, mode: lasso.mode, depth: view.peek((s) => s.depth) });
        }

        if (brushing) {
          if (cancelled) {
            brushing.pending = [];
          }

          // The rest of the stroke goes at once; `sendBrush` drops the stroke once nothing is pending.
          sendBrush(true);
        }
      }
    }
  };

  function setGesture(gesture: LocalUndoGesture | undefined) {
    view.transact((s) => { s.gesture = gesture; });
  }

  /** Keeps the shown result as one undo step and ends the session. */
  function apply(requestId?: string) {
    return finish('apply', requestId);
  }

  /** Ends the session without changes. */
  async function cancel() {
    await finish('cancel');
  }

  async function finish(type: 'apply' | 'cancel', requestId?: string) {
    const current = view.peek((s) => s.session);
    if (!current) {
      return;
    }

    close(current);
    const finishing = enqueue(current, () => ({ type }), requestId);
    return options.trackFinish?.(finishing) ?? finishing;
  }

  /** Clears the visible session without disturbing a newer one. */
  function close(current: UndoSession) {
    if (view.peek((s) => s.session) !== current) {
      return;
    }

    brushing = undefined;
    lassoing = undefined;
    view.transact((s) => {
      s.gesture = undefined;
      s.session = undefined;
      s.shown = undefined;
      s.depth = 1;
    });
  }

  /** Invalidates queued commands along with the preview they were for. */
  function interrupt(current: UndoSession) {
    current.interrupted = true;
    if (runningSession === current) {
      runningSession = undefined;
    }

    close(current);
  }

  /** Matches completions even when no state snapshot ever contained the preview. */
  function receiveReceipt(receipt: EditReceipt) {
    const current = runningSession;
    if (!current || current.engine !== options.engineSession() || receipt.kind !== 'edit' || receipt.status === 'rejected') {
      return;
    }

    if (current.opId === receipt.opId) {
      interrupt(current);
    }
  }

  /** A brush dab at `point`, its size following the pen pressure. */
  function dab(point: Point, contact: CanvasContact): StrokePoint {
    return { ...point, radius: Math.max(0.5, (currentSettings().size / 2) * contact.pressure) };
  }

  /** Sends pending dabs at the next frame. */
  function scheduleBrush() {
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      sendBrush(false);
    });
  }

  /**
   * Sends the dabs drawn since the last command, unless one is still waiting for its reply, which sends them when it
   * arrives. Each part repeats the previous part's last dab, so the stroke stays continuous. `ended` drops the stroke
   * once everything is sent.
   */
  function sendBrush(ended: boolean) {
    const stroke = brushing;
    if (!stroke) {
      return;
    }

    if (ended) {
      stroke.ended = true;
    }

    if (sending || !stroke.pending.length || !options.canStart()) {
      if (!sending && stroke.ended) {
        brushing = undefined;
        setGesture(undefined);
      }

      return;
    }

    const points = [...(stroke.last ? [stroke.last] : []), ...stroke.pending];
    stroke.last = stroke.pending.at(-1);
    stroke.pending = [];
    sending = true;
    const { hardness } = currentSettings();
    void mark({ type: 'brush', points, hardness, erase: stroke.erase, depth: view.peek((s) => s.depth) }).finally(() => {
      sending = false;
      if (brushing === stroke) {
        sendBrush(false);
      }
    }).catch(() => {});
  }

  /** Joins the visible session or opens one, capturing its identity when the mark is queued. */
  function mark(command: Extract<LocalUndoCommand, { type: 'tap' | 'lasso' | 'brush' }>) {
    const current = view.transact((s) => s.session ??= { engine: options.engineSession() });
    return enqueue(current, () => command);
  }

  /** Queues work for this session, including an explicit finish after its marks. */
  function enqueue(current: UndoSession, command: () => LocalUndoCommand, requestId?: string) {
    const sent = chain.then(() => {
      if (current.interrupted || isDisposed(owner) || current.engine !== options.engineSession()) {
        return;
      }

      return request(current, command(), requestId);
    });
    chain = sent.catch(() => {});
    return sent;
  }

  /** Runs the command against this session's preview and publishes replies for the visible session. */
  async function request(current: UndoSession, command: LocalUndoCommand, requestId?: string) {
    const finishing = command.type === 'apply' || command.type === 'cancel';
    const previewOpId = current.opId;
    if (finishing && previewOpId === undefined) {
      return;
    }

    // The finish command closes its own preview, so release ownership before posting it.
    runningSession = finishing ? undefined : current;
    const edit = {
      ...localUndoEdit.command(command),
      ...(previewOpId === undefined ? {} : { previewOpId }),
      ...(requestId === undefined ? {} : { requestId })
    };
    const result = await options.run(edit, (opId) => {
      if (runningSession === current && current.engine === options.engineSession() && !isDisposed(owner)) {
        current.opId = opId;
      }
    });
    if (current.interrupted || isDisposed(owner) || current.engine !== options.engineSession()) {
      return;
    }

    if (result.isErr()) {
      options.onError(result.error);
      return result;
    }

    if (finishing) {
      return result;
    }

    const opId = result.previewOpId;
    if (opId === undefined) {
      interrupt(current);
      return;
    }

    current.opId = opId;
    if (result.value) {
      view.transact((s) => {
        if (s.session === current) {
          s.shown = result.value as LocalUndoReply;
        }
      });
    }
  }
}

/** The mounted engine instance (`PaintEngine.session`), compared by identity only. */
type EngineSession = object;

/** Identity captured by queued work for one UI session, scoped to the engine that can own its preview. */
type UndoSession = {
  engine: EngineSession;
  opId?: number;
  interrupted?: boolean;
  queuedDepth?: number;
};

/** The local undo state and canvas action. */
export type LocalUndo = ReturnType<typeof createLocalUndo>;

/** A gesture marking the region, drawn over the canvas until it reaches the engine. */
export type LocalUndoGesture =
  | { kind: 'brush'; points: StrokePoint[]; erase: boolean }
  | { kind: 'lasso'; points: Point[]; mode: 'replace' | 'add' | 'subtract' };

/** Captures an append-only trail at its current length. Only a reader of the outline pays to copy it. */
function trail<P extends Point, const Style extends object>(points: P[], style: Style) {
  const length = points.length;
  return {
    ...style,
    get points() {
      return points.slice(0, length);
    }
  };
}

/**
 * Local undo settings: how the region is marked, how a brush stroke or lasso outline combines with it without
 * modifier keys (`new` replaces it with an outline and adds a brush stroke), and the mask brush's diameter in document
 * pixels and hardness from 0 to 1. The three modes are there to compare them with a pen. `area` stands in for Shift
 * and Alt on a tablet without a keyboard; held modifier keys win over it.
 */
export type LocalUndoSettings = {
  mode: 'brush' | 'lasso' | 'tap';
  area: 'new' | 'add' | 'remove';
  size: number;
  hardness: number;
};

/**
 * Brush and lasso both mark a region and can continue each other's session; taps collect strokes, a session of another
 * kind, so switching to or from the tap applies the open session first.
 */
function kindOf(mode: LocalUndoSettings['mode']) {
  return mode === 'tap' ? 'taps' : 'region';
}

const defaultSettings: LocalUndoSettings = { mode: 'brush', area: 'new', size: 80, hardness: 0.5 };

/** Stored settings, with defaults for missing or invalid values. */
function readSettings(stored: unknown): LocalUndoSettings {
  const record = typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>) : {};
  const number = (value: unknown, min: number, max: number, fallback: number) =>
    typeof value === 'number' && value >= min && value <= max ? value : fallback;
  return {
    mode: record.mode === 'lasso' || record.mode === 'tap' ? record.mode : 'brush',
    area: record.area === 'add' || record.area === 'remove' ? record.area : 'new',
    size: number(record.size, 1, maxLocalUndoBrush, defaultSettings.size),
    hardness: number(record.hardness, 0, 1, defaultSettings.hardness)
  };
}

/** Largest diameter of the mask brush in document pixels. */
export const maxLocalUndoBrush = 2000;

const entry = jsonSetting(settingsKeys.prefs.localUndo, defaultSettings, readSettings);
