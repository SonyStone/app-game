import type { Point, ViewSize } from '@app-game/paint-core/camera';
import { Show } from 'solid-js';
import { FloatingBar, FloatingBarSeparator } from '../../shared/ui/FloatingBar';
import { placeBeside } from '../../shared/ui/placeBeside';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import type { Frame } from '../frames';

/**
 * What to do with the picture in front once it is drawn over: hand it to another app, copy it, save it, or stop framing
 * it. It lies beside the frame, so that marking a screenshot up needs no menu.
 */
export function PictureBar(props: {
  frame: Frame;
  /** Document point to CSS pixels of the view. */
  toScreen: (point: Point) => Point;
  /** Available area in CSS pixels of the view. */
  size: ViewSize & { left?: number };
  /** Absent where the device cannot share a picture. */
  onShare?: () => void;
  /** Absent where the browser cannot copy a picture. */
  onCopy?: () => void;
  onSave: () => void;
  onClose: () => void;
}) {
  const placement = () => {
    const { left, top, width, height } = props.frame;
    const corners = [
      { x: left, y: top },
      { x: left + width, y: top },
      { x: left + width, y: top + height },
      { x: left, y: top + height }
    ].map(props.toScreen);
    return placeBeside(corners, props.size, { width: 210, height: 48 }, 10);
  };

  return (
    <FloatingBar placement={placement()} label="Picture">
      <Show when={props.onShare}>
        {(share) => (
          <button aria-label="Share picture" title={`Share ${props.frame.name}`} onClick={() => share()()}>
            <SketchIcon name="share" size={20} />
          </button>
        )}
      </Show>
      <Show when={props.onCopy}>
        {(copy) => (
          <button aria-label="Copy picture" title={`Copy ${props.frame.name}`} onClick={() => copy()()}>
            <SketchIcon name="copy" size={20} />
          </button>
        )}
      </Show>
      <button aria-label="Save picture" title={`Save ${props.frame.name} as PNG`} onClick={() => props.onSave()}>
        <SketchIcon name="save" size={20} />
      </button>
      <FloatingBarSeparator />
      <button
        aria-label="Close picture"
        title="Stop framing the picture; it stays on the canvas"
        onClick={() => props.onClose()}
      >
        <SketchIcon name="close" size={20} />
      </button>
    </FloatingBar>
  );
}
