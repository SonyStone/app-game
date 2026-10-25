import { For } from 'solid-js';
import type { CloudFrame, FrameHandle } from '../scene/cloud';
import styles from './SelectionFrame.module.css';

/** Corners first, then sides; sides are invisible strips along the frame's edges. */
const HANDLES: FrameHandle[] = [
  { x: -1, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: 1 },
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 }
];

/**
 * A Figma-style frame around the selected cloud with resize handles and its size in meters.
 * `onHandleDown` receives the pressed handle and its `pointerdown` event.
 */
export function SelectionFrame(props: {
  frame: CloudFrame;
  onHandleDown: (handle: FrameHandle, event: PointerEvent) => void;
}) {
  return (
    <div
      class={styles.frame}
      style={{
        left: `${props.frame.left}px`,
        top: `${props.frame.top}px`,
        width: `${props.frame.width}px`,
        height: `${props.frame.height}px`
      }}
    >
      <For each={HANDLES}>
        {(handle) => (
          <div
            data-frame-handle
            class={
              handle.x !== 0 && handle.y !== 0
                ? styles.corner
                : handle.x === 0
                  ? styles.horizontalEdge
                  : styles.verticalEdge
            }
            style={{
              left: `${(handle.x + 1) * 50}%`,
              top: `${(handle.y + 1) * 50}%`,
              cursor: handleCursor(handle)
            }}
            onPointerDown={(event) => props.onHandleDown(handle, event)}
          />
        )}
      </For>
      <div class={styles.dimensions}>
        {Math.round(props.frame.metersWide)} × {Math.round(props.frame.metersHigh)} m
      </div>
    </div>
  );
}

function handleCursor(handle: FrameHandle) {
  if (handle.x === 0) {
    return 'ns-resize';
  }

  if (handle.y === 0) {
    return 'ew-resize';
  }

  return handle.x === handle.y ? 'nwse-resize' : 'nesw-resize';
}
