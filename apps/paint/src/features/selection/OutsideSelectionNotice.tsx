import { floatingBarPrimary, NoticeBar } from '../../shared/ui/FloatingBar';
import { SketchIcon } from '../../shared/ui/SketchIcon';

/**
 * A notice over the canvas shown when a brush or eraser stroke completely misses an active selection,
 * explaining why nothing painted and offering a one-tap Deselect button.
 */
export function OutsideSelectionNotice(props: {
  onDeselect: () => void;
  onDismiss: () => void;
}) {
  return (
    <NoticeBar label="Outside selection">
      <span>
        <SketchIcon name="lasso" size={18} />
      </span>
      <span role="status">Selection active — strokes only paint inside it.</span>
      <button type="button" class={floatingBarPrimary} onClick={() => props.onDeselect()}>
        Deselect
      </button>
      <button type="button" aria-label="Close" onClick={() => props.onDismiss()}>
        <SketchIcon name="close" size={20} />
      </button>
    </NoticeBar>
  );
}
