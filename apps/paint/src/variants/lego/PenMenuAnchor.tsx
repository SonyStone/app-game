import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import styles from './LegoStudio.module.css';

/**
 * What Zen mode leaves on the screen: one finger-sized button at the free hand's edge that calls the pen menu to where
 * the pen last was, for pens without a side button. It shows the tool in use over the color it paints with.
 */
export function PenMenuAnchor(props: {
  /** The edge of the hand that does not hold the pen. */
  side: 'left' | 'right';
  icon: SketchIconName;
  color: string;
  /** The brush paints with the clear color, shown in place of `color`. */
  clear: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      class={styles.penAnchor}
      data-side={props.side}
      data-pen-button
      data-keeps-panel
      aria-label="Pen menu"
      aria-expanded={props.open ? 'true' : 'false'}
      onClick={() => props.onToggle()}
    >
      <SketchIcon name={props.icon} size={20} />
      <span
        class={[styles.penAnchorColor, props.clear && styles.clearColor]}
        style={{ background: props.clear ? undefined : props.color }}
      />
    </button>
  );
}
