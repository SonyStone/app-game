import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';
import styles from './Wire.module.css';

/**
 * The reference's wireframe kit: grey placeholders that stand for real content, so a demo shows the feature's shape
 * and motion and nothing else. Demos combine these with their own markup; `wire` exposes the classes for that.
 */
export const wire = styles;

/** A small browser window: a title bar with three dots and an address pill over `children`, which fills the rest. */
export function WireWindow(props: { children?: JSX.Element; class?: string }) {
  return (
    <div class={[styles.window, props.class]}>
      <div class={styles.titleBar} aria-hidden="true">
        <i />
        <i />
        <i />
        <span class={styles.address} />
      </div>
      <div class={styles.windowBody}>{props.children}</div>
    </div>
  );
}

/**
 * Page filler: a heading bar, `lines` text bars of varying width and, with `cards`, a row of that many cards. Grows
 * to its container's width.
 */
export function WirePage(props: { lines?: number; cards?: number; class?: string }) {
  return (
    <div class={[styles.page, props.class]} aria-hidden="true">
      <span class={[styles.bar, styles.heading]} />
      <For each={Array.from({ length: props.lines ?? 2 }, (_, index) => index)}>
        {(index) => <span class={styles.bar} style={{ width: `${86 - ((index * 23) % 40)}%` }} />}
      </For>
      <div class={styles.cards}>
        <For each={Array.from({ length: props.cards ?? 0 }, (_, index) => index)}>
          {() => (
            <span class={styles.card}>
              <span class={styles.bar} />
              <span class={styles.bar} style={{ width: '60%' }} />
            </span>
          )}
        </For>
      </div>
    </div>
  );
}

/** Text bars standing for a label; `width` in CSS units, 4em by default. */
export function WireLabel(props: { width?: string; class?: string }) {
  return <span class={[styles.bar, props.class]} style={{ width: props.width ?? '4em' }} aria-hidden="true" />;
}
