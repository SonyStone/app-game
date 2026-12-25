import { SketchIcon } from '../../shared/ui/SketchIcon';
import styles from './LegoStudio.module.css';

/**
 * Goes through the brushes with the free hand while the pen tries each on the drawing: shown beside the drawing for as
 * long as the brush library is kept open, so that the pen need not travel to its list and back for every brush.
 */
export function BrushStepper(props: {
  /** The edge of the hand that does not hold the pen, and how far the board reaches in from it, in CSS pixels. */
  side: 'left' | 'right';
  inset: number;
  onStep: (by: number) => void;
}) {
  return (
    <div
      class={styles.brushStepper}
      role="group"
      aria-label="Try brushes"
      data-keeps-panel
      style={{ [props.side]: `${props.inset}px` }}
    >
      <button type="button" aria-label="Previous brush" title="Previous brush · ," onClick={() => props.onStep(-1)}>
        <SketchIcon name="up" size={24} />
      </button>
      <button type="button" aria-label="Next brush" title="Next brush · ." onClick={() => props.onStep(1)}>
        <SketchIcon name="down" size={24} />
      </button>
    </div>
  );
}

/** The room the stepper takes from the edge, in CSS pixels: a finger-sized button and its plate. */
export const brushStepperWidth = 60;
