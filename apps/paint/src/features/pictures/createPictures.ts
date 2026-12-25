import { worldToScreen, type Camera, type ViewSize } from '@app-game/paint-core/camera';
import { placeImageEdit } from '@app-game/paint-core/composition/placeImageEdit';
import { placeImage } from '@app-game/paint-core/imageTiles';
import type { DocumentRect } from '@app-game/paint-core/layersInView';
import type { OperationSettlement } from '@app-game/paint-core/operations/document';
import { createEffect, createMemo, type Accessor } from 'solid-js';
import type { PaintEngine } from '../engine';
import type { Frame, Frames } from '../frames';
import { saveFile, type NativeShellClient, type ShellInfo } from '../native-shell';

/**
 * Pictures brought in to be drawn over, such as a screenshot to mark up: `open` lays one at its own size on free
 * canvas beside the drawing, under a layer for the notes, and frames it. While its frame is in view it is the picture in
 * front (`front`), which Copy, Share and Export picture take at its own size instead of the view; `close` drops the
 * frame and leaves the pixels.
 *
 * In the Android app, images other apps share with Paint open this way as they arrive, and Share hands the picture to
 * Android's share sheet. Must be created within a Solid owner.
 */
export function createPictures(options: {
  engine: Pick<PaintEngine, 'canEdit' | 'exportFile' | 'liveList'>;
  frames: Pick<Frames, 'activeFrame' | 'add' | 'close' | 'show'>;
  camera: { camera: Accessor<Camera>; current: () => Camera };
  size: Accessor<ViewSize>;
  /** The area the view shows, in document pixels. */
  visibleArea: () => DocumentRect;
  runEdit: (command: ReturnType<typeof placeImageEdit.command>, requestId: string) => Promise<OperationSettlement>;
  /** Adds an empty layer above the active one. */
  addLayer: () => unknown;
  /** Opens a picture as a command of its own, for one that another app shared. */
  receive: (file: File) => void;
  shell: { client: NativeShellClient | undefined; info: Accessor<ShellInfo | undefined> };
}) {
  const { engine, frames, camera, size, shell } = options;
  const front = createMemo(() => {
    const frame = frames.activeFrame();
    return frame && inView(frame) ? frame : undefined;
  });
  const nativeShares = () => shell.info()?.capabilities.includes('takeShared') ?? false;

  if (shell.client) {
    const { client } = shell;
    // What came before the drawing was ready waits in the shell; the event only says to look again.
    createEffect(
      () => engine.canEdit() && nativeShares(),
      (ready) => {
        if (!ready) {
          return;
        }

        void takeShared(client);
        return client.on('shared', () => void takeShared(client));
      }
    );
  }

  return {
    /** The framed picture the view shows; undefined while none is in view. */
    front,
    /**
     * Opens an image file to draw over: at one image pixel per document pixel, in the view or, where something is
     * painted there, on the first free place to its right, with an empty layer above it for the notes.
     */
    async open(file: File, requestId: string): Promise<OperationSettlement> {
      const picture = await imageSize(file);
      if (!picture) {
        return { status: 'refused', code: 'invalid-params', reason: 'This file is not an image Paint can read.' };
      }

      const name = pictureName(file);
      const rect = await freePlace(picture);
      const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const placed = await options.runEdit(placeImageEdit.command({ file, name, center, fit: rect }), requestId);
      if (placed.status !== 'committed') {
        return placed;
      }

      await options.addLayer();
      const frame = frames.add({ name, ...rect });
      if (frame) {
        frames.show(frame);
      }

      return placed;
    },
    /** Whether nothing is painted in the view, so that a pasted picture is one to draw over, not a part of a drawing. */
    viewIsEmpty: () => isFree(options.visibleArea()),
    /** Stops framing the picture in front; its pixels and the notes stay. */
    close() {
      const frame = front();
      if (frame) {
        frames.close(frame.id);
      }
    },
    /** What Export picture takes: the picture in front, or undefined for the view. */
    exported: () => {
      const frame = front();
      return frame && { region: regionOf(frame), name: `${frame.name}.png` };
    },
    /** Copies the picture in front, or else the view, to the clipboard as a PNG; absent where the browser cannot. */
    copy:
      typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write
        ? undefined
        : // Safari takes the clipboard only within the press, so the item gets the picture while it is still being made.
          () => navigator.clipboard.write([new ClipboardItem({ 'image/png': render() })]),
    /** Whether the device can hand a picture to another app. */
    canShare: () => nativeShares() || (!shell.client && browserShares()),
    /** Hands the picture in front, or else the view, to another app through the device's share sheet. */
    async share() {
      const name = `${front()?.name ?? 'Drawing'}.png`;
      const picture = await render();
      if (shell.client) {
        await saveFile(picture, name, shell.client, { share: true });
        return;
      }

      try {
        await navigator.share({ files: [new File([picture], name, { type: 'image/png' })] });
      } catch (error) {
        // Closing the share sheet shares nothing, as asked.
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          throw error;
        }
      }
    }
  };

  async function render() {
    const frame = front();
    const picture = await engine.exportFile('view', frame && { region: regionOf(frame) });
    if (picture.isErr()) {
      throw picture.error;
    }

    return picture.value;
  }

  /** Where a picture goes: the middle of the view, or right of whatever is painted there. */
  async function freePlace({ width, height }: ViewSize): Promise<DocumentRect> {
    const area = options.visibleArea();
    const place = placeImage(
      width,
      height,
      { x: area.left + area.width / 2, y: area.top + area.height / 2 },
      { width: Infinity, height: Infinity }
    );

    for (let tries = 0; tries < maxTries && !(await isFree(grown(place, freeMargin))); tries++) {
      place.left += Math.ceil(place.width / 2);
    }

    return place;
  }

  async function isFree(region: DocumentRect) {
    const listing = await engine.liveList(region, 1);
    return listing.isOk() && listing.value.tiles.length === 0;
  }

  function inView(frame: Frame) {
    const view = size();
    const corners = [
      { x: frame.left, y: frame.top },
      { x: frame.left + frame.width, y: frame.top },
      { x: frame.left + frame.width, y: frame.top + frame.height },
      { x: frame.left, y: frame.top + frame.height }
    ].map((corner) => worldToScreen(corner, camera.camera(), view));
    const xs = corners.map(({ x }) => x);
    const ys = corners.map(({ y }) => y);
    return Math.max(...xs) > 0 && Math.min(...xs) < view.width && Math.max(...ys) > 0 && Math.min(...ys) < view.height;
  }

  /** Opens the images other apps shared since the last look, in the order they came. */
  async function takeShared(client: NativeShellClient) {
    const shared = await client.request('takeShared', {});
    if (shared.isErr()) {
      return;
    }

    for (const { url, name, mime } of shared.value.files) {
      const response = await fetch(url).catch(() => undefined);
      if (response?.ok) {
        options.receive(new File([await response.blob()], name, { type: mime }));
      }
    }
  }
}

/** Pictures to draw over and the one in front; see {@link createPictures}. */
export type Pictures = ReturnType<typeof createPictures>;

/** Whether `file` is a picture rather than a drawing: any image but a Photoshop document. */
export function isPicture(file: File) {
  return file.type.startsWith('image/') && !/photoshop/.test(file.type) && !/\.ps[db]$/i.test(file.name);
}

/** Steps of half a picture to the right before one is laid over what is there. */
const maxTries = 64;
/** Free canvas kept around an opened picture, in document pixels. */
const freeMargin = 64;

async function imageSize(file: File): Promise<ViewSize | undefined> {
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    bitmap.close();
    return { width, height };
  } catch {
    return undefined;
  }
}

function browserShares() {
  try {
    return navigator.canShare?.({ files: [new File([''], 'picture.png', { type: 'image/png' })] }) ?? false;
  } catch {
    return false;
  }
}

/** The file's name without its extension, within what a frame's name holds. */
function pictureName(file: File) {
  return file.name.replace(/\.[^.]+$/, '').slice(0, 64) || 'Picture';
}

function regionOf({ left, top, width, height }: Frame): DocumentRect {
  return { left, top, width, height };
}

function grown({ left, top, width, height }: DocumentRect, by: number): DocumentRect {
  return { left: left - by, top: top - by, width: width + 2 * by, height: height + 2 * by };
}
