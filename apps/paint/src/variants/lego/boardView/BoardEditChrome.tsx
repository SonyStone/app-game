import { Show } from 'solid-js';
import { SketchIcon } from '../../../shared/ui/SketchIcon';
import type { Point } from '../board';
import styles from '../LegoStudio.module.css';

/** One toolbar with a stable footprint. Every gap and the grip start the same background drag. */
export function LayoutEditorBar(props: {
  ref: (element: HTMLElement) => void;
  pos: Point;
  selected: boolean;
  looks: boolean;
  kept: boolean;
  /** Whether the pen menu's plate is out to be edited. */
  penMenu: boolean;
  onDrag: (e: PointerEvent) => void;
  onOpenParts: () => void;
  onPenMenu: () => void;
  onDuplicate: () => void;
  onKeep: () => void;
  onLooks: () => void;
  onPutAway: () => void;
  onDone: () => void;
}) {
  return (
    <div
      ref={props.ref}
      role="toolbar"
      aria-label="Edit layout"
      data-pen-buttons
      class={styles.editBar}
      style={{ left: props.pos.x + 'px', top: props.pos.y + 'px' }}
      onPointerDown={(e) => {
        if (!(e.target as Element).closest('button')) {
          props.onDrag(e);
        }
      }}
    >
      <span class={styles.editBarGrip} aria-hidden="true">
        <SketchIcon name="grip" size={18} />
      </span>
      <button type="button" class={styles.editBarParts} onClick={props.onOpenParts}>
        <SketchIcon name="plus" size={16} />
        Parts
      </button>
      <button type="button" aria-pressed={props.penMenu ? 'true' : 'false'} onClick={props.onPenMenu}>
        Pen menu
      </button>
      <span class={styles.barDivider} />
      <button type="button" disabled={!props.selected} onClick={props.onDuplicate}>
        Duplicate
      </button>
      <button type="button" disabled={!props.selected} onClick={props.onKeep}>
        {props.kept ? 'Kept' : 'Keep as kit'}
      </button>
      <Show when={props.looks}>
        <button type="button" onClick={props.onLooks}>
          Look
        </button>
      </Show>
      <button type="button" disabled={!props.selected} onClick={props.onPutAway}>
        Put away
      </button>
      <span class={styles.barDivider} />
      <button type="button" class={styles.editBarDone} onClick={props.onDone}>
        Done
      </button>
    </div>
  );
}

/** Top discard/cancel capsule shown while carrying a part or panel. */
export function DiscardCapsule(props: { ref: (element: HTMLElement) => void; fromBox: boolean; over: boolean }) {
  return (
    <div ref={props.ref} class={styles.discardZone} role="status" data-over={props.over ? '' : undefined}>
      <SketchIcon name={props.fromBox ? 'close' : 'trash'} size={16} />
      <span>{props.fromBox ? 'Drop to cancel' : 'Drop to put away'}</span>
    </div>
  );
}
