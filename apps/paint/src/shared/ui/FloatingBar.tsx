import type { JSX } from '@solidjs/web';
import styles from './FloatingBar.module.css';

/**
 * A compact toolbar of icon buttons floating over the canvas, such as the transform and selection actions. Place it
 * with `placeBeside`; `left` is its horizontal center. Children are buttons, `FloatingBarSeparator`s and, for
 * hints, text.
 */
export function FloatingBar(props: { placement: { left: number; top: number }; label: string; children: JSX.Element }) {
  return (
    <div
      data-pen-buttons
      class={styles.bar}
      style={{ left: `${props.placement.left}px`, top: `${props.placement.top}px` }}
      role="toolbar"
      aria-label={props.label}
    >
      {props.children}
    </div>
  );
}

/** A thin divider between groups of a `FloatingBar`. */
export function FloatingBarSeparator() {
  return <span class={styles.separator} />;
}

/** Class of a `FloatingBar` button that applies the bar's work, such as Done. */
export const floatingBarPrimary = styles.primary;

/** A wrapping message and its actions. The containing notice stack owns placement. */
export function NoticeBar(props: {
  label: string;
  role?: 'alert' | 'alertdialog' | 'dialog';
  /** Identifies a dismissible popup to the host's outside-press handler. */
  ref?: (element: HTMLDivElement) => void;
  /** Keep the pen recovery action near the free hand. */
  side?: 'left' | 'right';
  children: JSX.Element;
}) {
  return (
    <div
      data-pen-buttons
      ref={props.ref}
      class={[styles.bar, styles.notice]}
      role={props.role ?? 'toolbar'}
      aria-label={props.label}
      data-side={props.side}
    >
      {props.children}
    </div>
  );
}
