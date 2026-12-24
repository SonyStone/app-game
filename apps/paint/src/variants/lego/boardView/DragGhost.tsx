import { createMemo, Show } from 'solid-js';
import { PickerScale } from '../../../shared/ui/createPickerPixels';
import { frameAt, type Point } from '../board';
import gripStyle from '../FloatingGrip.module.css';
import { useGrid } from '../grid';
import styles from '../LegoStudio.module.css';
import { BlockView } from '../PartsTray';
import { rectStyle } from './boardGeometry';
import type { Gesture } from './boardInteraction';
import { Plate } from './Plate';

/** Keep the silhouette and preview widgets fixed in local space. Only the transform follows the pointer. */
export function DragGhost(props: {
  drag: Extract<Gesture, { type: 'part' | 'panel' }>;
  offset: Point;
  overDiscard: boolean;
}) {
  const grid = useGrid();
  const cargo = createMemo(() => {
    const d = props.drag;
    return d.type === 'panel' ? d.entry : d.parts;
  });
  const floating = createMemo(() => {
    const d = props.drag;
    return d.type === 'part' ? d.floating : undefined;
  });
  const entry = createMemo(() => {
    const source = cargo();
    if (!Array.isArray(source)) {
      return source;
    }

    const panel = { id: 'ghost', parts: source, at: { x: 0, y: 0 }, floating: floating() };
    return { panel, frame: frameAt(grid.pitch(), panel, panel.at) };
  });
  const rect = () => entry().frame.rect;
  const style = () => {
    const d = props.drag;
    const grab = d.type === 'part' ? d.grab : d.start;
    const x = props.offset.x + d.point.x - grab.x + rect().left;
    const y = props.offset.y + d.point.y - grab.y + rect().top;

    return {
      transform: 'translate3d(' + x + 'px,' + y + 'px,0)',
      width: rect().width + 'px',
      height: rect().height + 'px'
    };
  };

  return (
    <div class={styles.ghost} data-drag-ghost="" data-discard={props.overDiscard ? '' : undefined} style={style()}>
      <Plate entries={[entry()]} live={false} />
      <div style={{ position: 'absolute', left: -rect().left + 'px', top: -rect().top + 'px' }}>
        <Show when={entry().frame.grip}>
          {(grip) => (
            <div class={gripStyle.grip} style={{ ...rectStyle(grip()), 'pointer-events': 'none' }}>
              <span />
            </div>
          )}
        </Show>
        <div style={{ position: 'absolute', left: entry().frame.origin.x + 'px', top: entry().frame.origin.y + 'px' }}>
          <PickerScale value={() => 1}>
            <BlockView parts={entry().panel.parts} immediate />
          </PickerScale>
        </div>
      </div>
      <Show when={!entry().panel.parts.length && props.drag.scene.editing}>
        <span class={styles.emptyPanel}>Drop parts here</span>
      </Show>
    </div>
  );
}
