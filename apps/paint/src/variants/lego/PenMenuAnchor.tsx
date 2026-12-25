import type { ToolLoan } from '../../features/tool-loan';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { createPartHold } from './boardView/createPartHold';
import styles from './LegoStudio.module.css';

/**
 * What Zen mode leaves on the screen: one finger-sized button at the free hand's edge that calls the pen menu to where
 * the pen last was, for pens without a side button. Held while the pen draws, it erases with the brush in use, as the
 * clear color does (`onHold`). It shows the tool in use over the color it paints with.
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
  /** Lends the brush the clear color for as long as the button is held; see `createToolLoan`. */
  borrow: (drawing?: PointerEvent) => ToolLoan | undefined;
  /** Paints with the clear color, at the start of a hold. */
  onHold: () => void;
}) {
  const hold = createPartHold((drawing) => props.borrow(drawing), () => props.onHold());

  return (
    <button
      type="button"
      class={styles.penAnchor}
      data-side={props.side}
      data-pen-button
      data-keeps-panel
      aria-label="Pen menu"
      aria-expanded={props.open ? 'true' : 'false'}
      title="Pen menu; hold it to erase with the brush"
      onPointerDown={hold}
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
