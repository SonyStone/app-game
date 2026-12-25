import type { Camera, Point, ViewSize } from '@app-game/paint-core/camera';
import type { DocumentRect } from '@app-game/paint-core/layersInView';
import type { PaintCommand } from '@app-game/paint-core/protocol';
import { createEffect, createMemo, untrack, type Accessor } from 'solid-js';
import { createDocumentFeatureValue, type SendFeature } from '../../shared/createDocumentFeatureValue';
import { framesFeature, type Frame, type FramesData } from './framesFeature';

/**
 * The UI half of the frames module, whose engine half is `framesFeature`: named rectangles on the canvas, saved with
 * the document, and the active frame, which the Layers panel lists layers of and a link names. Frames reset to those
 * of a document the engine loads. The engine watches the active frame's region, so that its state reports the layers
 * with paint in it. A page opened with `#frame=<id>` activates that frame and shows it once the document has it.
 * Must be created within a Solid owner.
 */
export function createFrames(options: {
  /** Current document features; older documents without frames start with an empty list. */
  features: Accessor<Readonly<Record<string, unknown>> | undefined>;
  /** Whether document commands are accepted. */
  canUpdate: Accessor<boolean>;
  send: (command: Extract<PaintCommand, { type: 'feature' | 'watch-regions' }>) => Promise<unknown> | void;
  /** Moves the view, for `goTo`. */
  navigate: (camera: Camera) => void;
  camera: Accessor<Camera>;
  size: Accessor<ViewSize>;
  /** The lasso outline, whose bounds a new frame takes; fewer than three points leave it the view. */
  selection?: Accessor<readonly Point[]>;
}) {
  const { value: data, write } = createDocumentFeatureValue<FramesData>(options.features, framesFeature, emptyFrames);
  const activeFrame = createMemo(() => {
    const { frames, active } = data();
    return frames.find((frame) => frame.id === active);
  }, { equals: (a, b) => a?.id === b?.id && a?.name === b?.name &&
    a?.left === b?.left && a?.top === b?.top && a?.width === b?.width && a?.height === b?.height });
  /** The frame a link named, until it is shown. */
  let linked = linkedFrame();
  createEffect(
    () => (linked !== undefined && options.canUpdate() ? data().frames.some((frame) => frame.id === linked) : false),
    (found) => {
      if (found && linked !== undefined) {
        const id = linked;
        linked = undefined;
        untrack(() => {
          change({ ...data(), active: id });
          show(data().frames.find((frame) => frame.id === id)!);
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
     * nothing while commands wait. `given` names the frame and says where it lies instead.
     */
    add(given?: Omit<Frame, 'id'>, send?: SendFeature): Frame | undefined {
      const { frames } = data();
      const frame: Frame = { id: crypto.randomUUID(), ...(given ?? { name: nextName(frames), ...newRect() }) };
      return change({ frames: [...frames, frame], active: frame.id }, send) ? frame : undefined;
    },
    /** Makes `id` the active frame, or none for the whole canvas. */
    activate: (id: string | undefined, send?: SendFeature) => change({ ...data(), active: id }, send),
    rename(id: string, name: string, send?: SendFeature) {
      const trimmed = name.trim().slice(0, 64);
      const current = data();
      return (
        trimmed !== '' &&
        change({
          ...current,
          frames: current.frames.map((frame) => (frame.id === id ? { ...frame, name: trimmed } : frame))
        }, send)
      );
    },
    /** Gives frame `id` a new rectangle, in whole document pixels of at least one per side. */
    resize(id: string, rect: DocumentRect, send?: SendFeature) {
      const left = Math.round(rect.left),
        top = Math.round(rect.top);
      const width = Math.max(1, Math.round(rect.left + rect.width) - left),
        height = Math.max(1, Math.round(rect.top + rect.height) - top);
      const current = data();
      return change({ ...current,
        frames: current.frames.map((frame) => (frame.id === id ? { ...frame, left, top, width, height } : frame))
      }, send);
    },
    remove(id: string, send?: SendFeature) {
      const { frames, active } = data();
      return change({ frames: frames.filter((frame) => frame.id !== id), active: active === id ? undefined : active }, send);
    },
    /** Removes frame `id` and makes the last of the others active. */
    close(id: string, send?: SendFeature) {
      const frames = data().frames.filter((frame) => frame.id !== id);
      return change({ frames, active: frames.at(-1)?.id }, send);
    },
    goTo(id: string) {
      const frame = data().frames.find((candidate) => candidate.id === id);
      if (frame) {
        show(frame);
      }
    },
    show,
    /** A link to this page that opens frame `id`; frames live in this device's document, so only here. */
    linkTo: (id: string) => `${location.origin}${location.pathname}${location.search}#frame=${encodeURIComponent(id)}`
  };

  /** Whole document pixels around the selection, or covering the view. */
  function newRect(): DocumentRect {
    const points = options.selection?.() ?? [];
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

    const camera = options.camera(),
      size = options.size();
    const width = Math.round(size.width / camera.zoom),
      height = Math.round(size.height / camera.zoom);
    return { left: Math.round(camera.x - width / 2), top: Math.round(camera.y - height / 2), width, height };
  }

  /** Fits `frame` in the view, upright, with a margin. */
  function show(frame: DocumentRect) {
    const size = options.size();
    options.navigate({
      ...options.camera(),
      x: frame.left + frame.width / 2,
      y: frame.top + frame.height / 2,
      zoom: Math.min(size.width / frame.width, size.height / frame.height) * 0.9,
      angle: 0
    });
  }

  /** Replaces the frames; returns false, changing nothing, while document commands are suspended. */
  function change(next: FramesData, send: SendFeature = options.send): boolean {
    if (!options.canUpdate()) {
      return false;
    }

    write(next, send);
    return true;
  }
}

const emptyFrames: FramesData = { frames: [] };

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
