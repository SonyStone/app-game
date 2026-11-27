import type { JSX } from '@solidjs/web';
import styles from './PopoverHeader.module.css';

/**
 * A popover's title row, sticky at the top of its scrolling body: the title on the left, optional controls on the
 * right. It takes its background from `--pc-card-solid`, the card color of the popover around it.
 */
export function PopoverHeader(props: { title: string; children?: JSX.Element }) {
  return (
    <header class={styles.header}>
      <h2>{props.title}</h2>
      {props.children}
    </header>
  );
}
