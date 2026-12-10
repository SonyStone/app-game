import { useContext } from 'solid-js';
import type { PropertyPath, PropertyValue } from '../../features/properties';
import { capturePointer } from '../../shared/ui/capturePointer';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import type { Span } from './board';
import { LegoServicesContext } from './LegoServices';
import styles from './LegoStudio.module.css';
import { PartFrame } from './PartFrame';

/**
 * A setting's row in the brush studio, built from the setting's own part (`kind`) as it lies on the board: one tile,
 * its grip at the left end and the part across the rest, a number's slider one cell high, the pressure curve's graph
 * taller (`tall`). Derives its board label once from the bound property path (`path`), while the part shows `name`
 * (the setting's short section label) when supplied.
 *
 * Only the grip lifts: a press on it calls `onLift` with the press, keeping the pointer captured by the grip so its
 * moves arrive while the studio is out of the way. Enter or Space on the focused grip calls `onPlace` instead, to put
 * the part on the board without dragging. The grip shows a pin in the accent while a part of `kind` already lies on
 * the board (`onBoard`).
 */
export function StudioSettingRow(props: {
  /** Typed property path whose bound UI metadata supplies the setting's board label. */
  path: PropertyPath<PropertyValue>;
  kind: string;
  /** The span and look the part shows in the row, as a part of that span on the board would. */
  span: Span;
  look: string;
  /** A row as tall as the curve's graph wants, rather than one cell. */
  tall?: boolean;
  /** The name the part shows in the row; its board label by default. */
  name?: string;
  onBoard: boolean;
  onLift: (event: PointerEvent) => void;
  onPlace: () => void;
}) {
  const services = useContext(LegoServicesContext);
  const binding = services?.properties.bind(props.path);
  const label = () => binding?.ui()?.label ?? props.name ?? props.kind;

  return (
    <div
      class={styles.studioSetting}
      data-on-board={props.onBoard ? '' : undefined}
      data-tall={props.tall ? '' : undefined}
    >
      <button
        type="button"
        class={styles.studioGrip}
        aria-label={`Put ${label()} on the board${props.onBoard ? ' (already on the board)' : ''}`}
        aria-keyshortcuts="Enter Space"
        title={
          props.onBoard
            ? `${label()} is on the board. Drag to put another there`
            : `Drag to keep ${label()} on the board`
        }
        onPointerDown={(event) => {
          if (event.button !== 0) {
            return;
          }

          capturePointer(event);
          props.onLift(event);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            props.onPlace();
          }
        }}
      >
        <span class={styles.studioGripPin}>
          <SketchIcon name="pin" size={18} />
        </span>
      </button>
      <div class={styles.studioTile}>
        <PartFrame kind={props.kind} span={props.span} look={props.look} label={props.name} />
      </div>
    </div>
  );
}
