import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { Show } from 'solid-js';
import { SketchIcon } from '../../../shared/ui/SketchIcon';
import type { Point, Rect } from '../board';
import styles from '../LegoStudio.module.css';
import { SelectionBar } from '../SelectionBar';
import { rectStyle } from './boardGeometry';

/** Floating edit-mode toolbar (`[ ⠿  ＋ Parts  Done ]`) draggable by its grip. */
export function EditBar(props: {
  ref: (element: HTMLElement) => void;
  pos: Point;
  onGripPointerDown: (event: PointerEvent) => void;
  onOpenParts: () => void;
  onDone: () => void;
}) {
  return (
    <div
      ref={props.ref}
      class={styles.editBar}
      role="toolbar"
      aria-label="Edit layout"
      data-lego-overlay={paintDebugEnabled ? 'editBar' : undefined}
      data-keeps-panel
      style={{ left: `${props.pos.x}px`, top: `${props.pos.y}px` }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        class={styles.editBarGrip}
        aria-label="Move edit bar"
        onPointerDown={(event) => props.onGripPointerDown(event)}
      >
        <SketchIcon name="grip" size={16} />
      </button>
      <button type="button" class={styles.editBarParts} onClick={() => props.onOpenParts()}>
        <SketchIcon name="plus" size={16} />
        Parts
      </button>
      <button type="button" class={styles.editBarDone} onClick={() => props.onDone()}>
        Done
      </button>
    </div>
  );
}

/** Top discard/cancel capsule shown while carrying a part or panel. */
export function DiscardCapsule(props: {
  ref: (element: HTMLElement) => void;
  fromBox: boolean;
  over: boolean;
}) {
  return (
    <div
      ref={props.ref}
      class={styles.discardZone}
      role="status"
      data-lego-overlay={paintDebugEnabled ? 'discardCapsule' : undefined}
      data-over={props.over ? '' : undefined}
    >
      <SketchIcon name={props.fromBox ? 'close' : 'trash'} size={16} />
      <span>{props.fromBox ? 'Drop to cancel' : 'Drop to put away'}</span>
    </div>
  );
}

/** Edit-mode overlays inside the board layer: onboarding hint, marquee selection band, outline, and `SelectionBar`. */
export function BoardSelectionOverlay(props: {
  showHint: boolean;
  band: Rect | undefined;
  selectionRect: Rect | undefined;
  showBar: boolean;
  safeArea: Rect;
  avoid: Rect | undefined;
  sizableJoins: string | undefined;
  looks: boolean;
  dock: 'dock' | 'undock' | undefined;
  kept: boolean;
  onPutAway: () => void;
  onDuplicate: () => void;
  onKeep: () => void;
  onToggleDock: () => void;
  onLooks: () => void;
  /** Receives the selection toolbar element while mounted, and `undefined` on disposal. */
  selectionBarRef?: (element: HTMLElement | undefined) => void;
}) {
  return (
    <>
      <Show when={props.showHint}>
        <p class={styles.editHint} role="status">
          Tap a part to select it · drag to move · long press for quick menu
        </p>
      </Show>
      <Show when={props.band}>
        {(dragged) => <div class={styles.band} style={rectStyle(dragged())} />}
      </Show>
      <Show when={!props.band && props.selectionRect}>
        {(rect) => (
          <>
            <div class={styles.selection} data-joins={props.sizableJoins} style={rectStyle(rect())} />
            <Show when={props.showBar}>
              <SelectionBar
                debugRef={paintDebugEnabled ? props.selectionBarRef : undefined}
                rect={rect()}
                area={props.safeArea}
                avoid={props.avoid}
                looks={props.looks}
                dock={props.dock}
                kept={props.kept}
                onPutAway={props.onPutAway}
                onDuplicate={props.onDuplicate}
                onKeep={props.onKeep}
                onToggleDock={props.onToggleDock}
                onLooks={props.onLooks}
              />
            </Show>
          </>
        )}
      </Show>
    </>
  );
}
