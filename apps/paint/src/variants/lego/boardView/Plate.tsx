import { createMemo, useContext } from 'solid-js';
import { padded, panelPadding, partData, type Part, type View } from '../board';
import { useGrid } from '../grid';
import { LegoServicesContext } from '../LegoServices';
import styles from '../LegoStudio.module.css';
import { lookOf } from '../parts';
import type { VisiblePanelEntry } from '../windows';
import { isCutoutPart, usesSquircleCorners } from './cutoutPath';
import { plateContour } from './plateContour';

/** Board-wide plate, or a local plate at the origin of a floating window or folder. */
export function Plate(props: {
  entries: VisiblePanelEntry[];
  view?: View;
  live: boolean;
  isCarried?: (id: string) => boolean;
}) {
  const grid = useGrid();
  const services = useContext(LegoServicesContext);
  const path = createMemo(() => {
    const entries = props.entries;
    const carried = props.isCarried;
    const regions = carried
      ? entries.flatMap(({ panel, frame }) => {
          const remaining = panel.parts.filter((p) => !carried(p.id));

          if (remaining.length === panel.parts.length) {
            return frame.regions;
          }

          if (!remaining.length) {
            return panel.floating || panel.owner ? [frame.rect] : [];
          }

          const boxes = remaining.map((p) => padded(frame.tiles.get(p.id)!));

          if (frame.grip) {
            boxes.push({ ...frame.grip, height: frame.grip.height + panelPadding });
          }

          return boxes;
        })
      : entries.flatMap((e) => e.frame.regions);
    const holes = props.live
      ? entries.flatMap(({ panel, frame }) =>
          panel.parts.filter((p) => !carried?.(p.id) && hasCutout(p, grid)).map((p) => frame.tiles.get(p.id)!)
        )
      : [];
    return plateContour(
      regions,
      grid.pitch(),
      usesSquircleCorners(services?.workspace.corners() ?? 'squircle'),
      holes,
      props.view
    );
  });
  const bounds = () => (props.view ? undefined : props.entries[0]?.frame.rect);
  return (
    <svg class={styles.plateContour} aria-hidden="true" data-plate-contour="">
      <path
        fill={props.entries[0]?.panel.owner || (props.live && props.entries[0]?.panel.pen) ? 'var(--lego-modal)' : 'var(--lego-plate)'}
        fill-rule="evenodd"
        d={path()}
        transform={bounds() ? 'translate(' + -bounds()!.left + ' ' + -bounds()!.top + ')' : undefined}
      />
    </svg>
  );
}

/** Tile fill and SVG hole must agree, including when a stored part is unreadable. */
export function hasCutout(part: Part, grid: ReturnType<typeof useGrid>) {
  return !part[partData]?.invalid && isCutoutPart(part, lookOf(part, grid.room(part.span)));
}
