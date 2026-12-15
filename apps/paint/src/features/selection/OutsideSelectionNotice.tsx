import type { ViewSize } from '@app-game/paint-core/camera';
import { FloatingBar, floatingBarPrimary } from '../../shared/ui/FloatingBar';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import styles from './Selection.module.css';

/**
 * A notice at the top of the canvas shown when a brush or eraser stroke completely misses an active selection,
 * explaining why nothing painted and offering a one-tap Deselect button.
 */
export function OutsideSelectionNotice(props: {
  size: ViewSize;
  onDeselect: () => void;
  onDismiss: () => void;
}) {
  return (
    <FloatingBar placement={{ left: props.size.width / 2, top: noticeTop }} label="Outside selection">
      <span>
        <SketchIcon name="lasso" size={18} />
      </span>
      <span role="status">Selection active — strokes only paint inside it.</span>
      <button type="button" class={`${floatingBarPrimary} ${styles.noticeAction}`} onClick={() => props.onDeselect()}>
        Deselect
      </button>
      <button type="button" aria-label="Close" onClick={() => props.onDismiss()}>
        <SketchIcon name="close" size={20} />
      </button>
    </FloatingBar>
  );
}

/** Distance of the notice from the top of the canvas, clearing top bars in both Classic and LEGO workspaces. */
const noticeTop = 72;
