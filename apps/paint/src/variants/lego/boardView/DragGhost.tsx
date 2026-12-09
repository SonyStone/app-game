import { Show } from 'solid-js';
import { PickerScale } from '../../../shared/ui/createPickerPixels';
import { partData, type Point } from '../board';
import { useGrid } from '../grid';
import styles from '../LegoStudio.module.css';
import { PartFrame } from '../PartFrame';
import { lookOf } from '../parts';
import { BlockView } from '../PartsTray';
import type { PartDrag } from './boardInteraction';

/** Floating 1:1 preview ghost following the pointer while a part or kit block is carried. */
export function DragGhost(props: {
  drag: PartDrag;
  overlay: Point;
  overDiscard: boolean;
}) {
  const grid = useGrid();

  return (
    <div
      class={[styles.ghost, props.drag.block ? styles.ghostBlock : styles.part]}
      data-discard={props.overDiscard ? '' : undefined}
      style={{
        left: `${props.drag.point.x - props.overlay.x - props.drag.grab.x}px`,
        top: `${props.drag.point.y - props.overlay.y - props.drag.grab.y}px`,
        width: `${grid.length(props.drag.span.columns)}px`,
        height: `${grid.length(props.drag.span.rows)}px`,
        // As large as it will be on the 1:1 board, held where it was taken.
        'transform-origin': `${props.drag.grab.x}px ${props.drag.grab.y}px`,
        scale: '1.06'
      }}
    >
      <PickerScale value={() => 1}>
        <Show
          when={props.drag.block}
          fallback={
            <PartFrame
              class={styles.content}
              mode="preview"
              immediate
              kind={props.drag.kind}
              missing={!!props.drag[partData]?.invalid}
              span={props.drag.span}
              look={lookOf(props.drag, grid.room(props.drag.span))}
              onPopup={() => {}}
            />
          }
        >
          {(block) => <BlockView parts={block().parts} immediate />}
        </Show>
      </PickerScale>
    </div>
  );
}
