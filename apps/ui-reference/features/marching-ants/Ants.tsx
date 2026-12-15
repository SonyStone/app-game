import { makeEventListener } from '@solid-primitives/event-listener';
import { createSignal } from 'solid-js';
import styles from './Ants.module.css';

/** Screen-sized complementary dashes. CSS owns animation; hidden documents and reduced motion pause it. */
export function Ants(props: { d: string; part?: string }) {
  const [hidden, setHidden] = createSignal(document.hidden);
  makeEventListener(document, 'visibilitychange', () => setHidden(document.hidden));

  return (
    <g
      data-part={props.part ?? 'marching-ants'}
      class={styles.ants}
      style={{ 'animation-play-state': hidden() ? 'paused' : 'running' }}
    >
      <path class={styles.dark} d={props.d} />
      <path class={styles.light} d={props.d} />
    </g>
  );
}
