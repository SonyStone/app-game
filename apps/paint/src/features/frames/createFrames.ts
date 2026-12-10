import type { Camera, Point, ViewSize } from '@app-game/paint-core/camera';
import type { DocumentRect } from '@app-game/paint-core/layersInView';
import type { PaintCommand } from '@app-game/paint-core/protocol';
import { createEffect, createMemo, latest, untrack, type Accessor } from 'solid-js';
import { createImmediateSignal } from '../../shared/createImmediateSignal';
import { framesFeature, type Frame, type FramesData } from './framesFeature';

/**
 * The UI half of the frames module, whose engine half is `framesFeature`: named rectangles on the canvas, saved with
 * the document, and the active frame, which the Layers panel lists layers of and a link names. Frames reset to those
 * of a document the engine loads. The engine watches the active frame's region, so that its state reports the layers
 * with paint in it. A page opened with `#frame=<id>` activates that frame and shows it once the document has it.
 * Must be created within a Solid owner.
 */
export function createFrames(options: {
  /** Feature data of the loaded document; without frame data the current frames stay. */
  restored: Accessor<Readonly<Record<string, unknown>> | undefined>;
  /** Whether document commands are accepted. */
  canUpdate: Accessor<boolean>;
  send: (command: Extract<PaintCommand, { type: 'feature' | 'watch-regions' }>) => void;
  /** Moves the view, for `goTo`. */
  navigate: (camera: Camera) => void;
  camera: Accessor<Camera>;
  size: Accessor<ViewSize>;
  /** The lasso outline, whose bounds a new frame takes; fewer than three points leave it the view. */
  selection?: Accessor<readonly Point[]>;
}) {
  const [data, setData, currentData] = createImmediateSignal<FramesData>(
    framesFeature.read(untrack(options.restored)) ?? { frames: [] }
  );
  // A loaded document brings its own frames.
  createEffect(options.restored, (restored) => {
    const frames = framesFeature.read(restored);
    if (frames) {
      setData(frames);
    }
  });
  const activeFrame = createMemo(() => data().frames.find((frame) => frame.id === data().active));
  /** The frame a link named, until it is shown. */
  let linked = linkedFrame();
  createEffect(
    () => (linked !== undefined && options.canUpdate() ? data().frames.some((frame) => frame.id === linked) : false),
    (found) => {
      if (found && linked !== undefined) {
        const id = linked;
        linked = undefined;
        untrack(() => {
          change({ ...currentData(), active: id });
          goTo(id);
        });
      }
    }
  );
  // The engine reports the layers with paint in the active frame; a new engine is told again once it accepts commands.
  createEffect(
    (): Extract<PaintCommand, { type: 'watch-regions' }> | undefined => {
      if (!options.canUpdate()) {
        return undefined;
      }

      const frame = activeFrame();
      return { type: 'watch-regions', regions: frame ? { [frameRegion]: rect(frame) } : {} };
    },
    (command) => {
      if (command) {
        untrack(() => options.send(command));
      }
    }
  );

  return {
    /** Whether the engine can accept frame edits now. */
    canUpdate: options.canUpdate,
    frames: () => data().frames,
    activeFrame,
    /**
     * Adds a frame around the lasso selection, or else covering the view, upright, and makes it active. Returns it, or
     * nothing while commands wait.
     */
    add(send?: SendFrames): Frame | undefined {
      const frame: Frame = { id: crypto.randomUUID(), name: nextName(currentData().frames), ...newRect() };
      return change({ frames: [...currentData().frames, frame], active: frame.id }, send) ? frame : undefined;
    },
    /** Makes `id` the active frame, or none for the whole canvas. */
    activate: (id: string | undefined, send?: SendFrames) => change({ ...currentData(), active: id }, send),
    rename(id: string, name: string, send?: SendFrames) {
      const trimmed = name.trim().slice(0, 64);
      return (
        trimmed !== '' &&
        change({
          ...currentData(),
          frames: currentData().frames.map((frame) => (frame.id === id ? { ...frame, name: trimmed } : frame))
        }, send)
      );
    },
    /** Gives frame `id` a new rectangle, in whole document pixels of at least one per side. */
    resize(id: string, rect: DocumentRect, send?: SendFrames) {
      const left = Math.round(rect.left),
        top = Math.round(rect.top);
      const width = Math.max(1, Math.round(rect.left + rect.width) - left),
        height = Math.max(1, Math.round(rect.top + rect.height) - top);
      return change({
        ...currentData(),
        frames: currentData().frames.map((frame) => (frame.id === id ? { ...frame, left, top, width, height } : frame))
      }, send);
    },
    remove(id: string, send?: SendFrames) {
      const { frames, active } = currentData();
      return change({ frames: frames.filter((frame) => frame.id !== id), active: active === id ? undefined : active }, send);
    },
    goTo,
    /** A link to this page that opens frame `id`; frames live in this device's document, so only here. */
    linkTo: (id: string) => `${location.origin}${location.pathname}${location.search}#frame=${encodeURIComponent(id)}`
  };

  /** Whole document pixels around the selection, or covering the view. */
  function newRect(): DocumentRect {
    const points = latest(() => options.selection?.() ?? []);
    if (points.length >= 3) {
      const left = Math.floor(Math.min(...points.map(({ x }) => x))),
        top = Math.floor(Math.min(...points.map(({ y }) => y)));
      return {
        left,
        top,
        width: Math.max(1, Math.ceil(Math.max(...points.map(({ x }) => x))) - left),
        height: Math.max(1, Math.ceil(Math.max(...points.map(({ y }) => y))) - top)
      };
    }

    const camera = latest(options.camera),
      size = latest(options.size);
    const width = Math.round(size.width / camera.zoom),
      height = Math.round(size.height / camera.zoom);
    return { left: Math.round(camera.x - width / 2), top: Math.round(camera.y - height / 2), width, height };
  }

  /** Fits frame `id` in the view, upright, with a margin. */
  function goTo(id: string) {
    const frame = currentData().frames.find((candidate) => candidate.id === id);
    if (!frame) {
      return;
    }

    const size = latest(options.size);
    options.navigate({
      ...latest(options.camera),
      x: frame.left + frame.width / 2,
      y: frame.top + frame.height / 2,
      zoom: Math.min(size.width / frame.width, size.height / frame.height) * 0.9,
      angle: 0
    });
  }

  /** Replaces the frames; returns false, changing nothing, while document commands are suspended. */
  function change(next: FramesData, send: SendFrames = options.send): boolean {
    if (!latest(options.canUpdate)) {
      return false;
    }

    const command = framesFeature.command(next);
    setData(command.command);
    send(command);
    return true;
  }
}

type SendFrames = (command: Extract<PaintCommand, { type: 'feature' }>) => void;

/** The frames module's state and commands. */
export type Frames = ReturnType<typeof createFrames>;

/** The region name under which the engine reports the layers in the active frame. */
export const frameRegion = 'frame';

/** The frame id in the page's `#frame=<id>` link, if any. */
function linkedFrame() {
  const encoded = typeof location === 'undefined' ? undefined : /^#frame=(.+)$/.exec(location.hash)?.[1];
  try {
    return encoded === undefined ? undefined : decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}

/** A frame's rectangle. */
function rect({ left, top, width, height }: Frame): DocumentRect {
  return { left, top, width, height };
}

/** `Frame N` with the smallest N not yet used. */
function nextName(frames: readonly Frame[]) {
  const names = new Set(frames.map((frame) => frame.name));
  let index = 1;
  while (names.has(`Frame ${index}`)) {
    index++;
  }

  return `Frame ${index}`;
}
