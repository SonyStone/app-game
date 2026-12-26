import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import styles from './PanelHeader.module.css';
import { SketchIcon, type SketchIconName } from './SketchIcon';

/**
 * The header every panel of the editor starts with, so that a hand finds the same things in the same places: the way
 * back at the left on a page inside a panel, the panel's name, its own commands (`PanelButton`), and Close at the right.
 *
 * Its measures and colors are the host's: `--panel-small-control` (the buttons' side, 36 px), `--panel-title` (the
 * name's size, 15 px), `--panel-pad` (the padding of the panel around it, which it reaches over), `--panel-hover`,
 * `--panel-chosen` and `--panel-chosen-ink` for a button that is on, `--panel-radius` and `--panel-accent`.
 */
export function PanelHeader(props: {
  title: string;
  /** Before the name, as the picture of the layer a panel is about. */
  lead?: JSX.Element;
  /** In the name's place, as the field that renames it. */
  naming?: JSX.Element;
  /** Leads to the page this one was opened from, named `label`. */
  back?: { label: string; onBack: () => void };
  onClose?: () => void;
  /** Takes a press beside the header's buttons, as to move the panel by it. */
  onPointerDown?: JSX.EventHandler<HTMLElement, PointerEvent>;
  /** The panel's own commands. */
  children?: JSX.Element;
}) {
  return (
    <header class={styles.header} data-panel-header onPointerDown={(event) => props.onPointerDown?.(event)}>
      <Show when={props.back}>
        {(back) => (
          <PanelButton label={back().label} title={`Back to ${back().label}`} icon="left" onPress={() => back().onBack()} />
        )}
      </Show>
      {props.lead}
      <Show when={props.naming} fallback={<h2 title={props.title}>{props.title}</h2>}>
        {props.naming}
      </Show>
      {props.children}
      <Show when={props.onClose}>
        {(close) => <PanelButton label="Close" icon="close" onPress={() => close()()} />}
      </Show>
    </header>
  );
}

/** A command or, with `on`, a switch of a panel's header. */
export function PanelButton(props: {
  label: string;
  /** What the button does, where its name does not say; the name by default. */
  title?: string;
  icon: SketchIconName;
  on?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      class={styles.button}
      aria-label={props.label}
      title={props.title ?? props.label}
      aria-pressed={props.on === undefined ? undefined : props.on ? 'true' : 'false'}
      disabled={props.disabled}
      onClick={() => props.onPress()}
    >
      <SketchIcon name={props.icon} size={18} />
    </button>
  );
}
