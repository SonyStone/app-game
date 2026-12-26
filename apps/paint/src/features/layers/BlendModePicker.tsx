import type { GroupBlendMode } from '@app-game/paint-core/document';
import { createEventListener } from '@solid-primitives/event-listener';
import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show } from 'solid-js';
import { blendModeCatalog, passThroughMode } from './blendModeCatalog';
import { BlendModeGrid, BlendPreview } from './BlendModeGrid';
import type { createBlendPictures } from './createBlendPictures';
import styles from './LayerControls.module.css';

/**
 * The layer blend mode as a dropdown, as in Photoshop's Layers panel: the button shows the current mode and opens all of
 * them at once (`BlendModeGrid`), each with what it does to the drawing, so that a mode can be chosen by its look rather
 * than its name. A host colors the list through the `--blend-grid-*` properties on `blendList`. For a folder it offers
 * Pass Through first. It closes on a choice, Escape or a press outside, window resize or ancestor scroll.
 */
export function BlendModePicker(props: {
  /** Host classes theme the trigger and top-layer menu without copying their behavior. */
  classes?: Record<string, string>;
  compact?: boolean;
  /** What the list starts with, as a host's panel header; `close` puts the list away. */
  header?: (close: () => void) => JSX.Element;
  mode: GroupBlendMode;
  /** The mode is a folder's, which can also let its layers through as they are. */
  folder?: boolean;
  /** Whether the document blends in linear light, which the previews show. */
  linear: boolean;
  /** Starts keeping pictures of the drawing for the open list; it shows samples without them. */
  pictures?: () => ReturnType<typeof createBlendPictures> | undefined;
  onChange: (mode: GroupBlendMode) => void;
}) {
  const [open, setOpen] = createSignal(false);
  let menu!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  const modes = () => (props.folder ? [passThroughMode, ...blendModeCatalog] : blendModeCatalog);
  const current = () => modes().find((mode) => mode.id === props.mode) ?? blendModeCatalog[0]!;
  const choose = (mode: GroupBlendMode) => {
    setOpen(false);
    trigger.focus();
    if (mode !== props.mode) {
      props.onChange(mode);
    }
  };

  createEventListener(
    () => (open() ? window : undefined),
    'resize',
    () => setOpen(false)
  );
  createEventListener(
    () => (open() ? window : undefined),
    'scroll',
    (event) => {
      // Scrolling the options does not move the trigger; only its ancestors do.
      if (event.target === document || (event.target instanceof Element && event.target.contains(trigger))) {
        setOpen(false);
      }
    },
    { capture: true, passive: true }
  );

  createEffect(open, (isOpen) => {
    if (!isOpen) {
      return;
    }

    menu.showPopover();
    const anchor = trigger.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8))}px`;
    menu.style.top = `${
      anchor.bottom + height + 4 <= window.innerHeight - 8 ? anchor.bottom + 4 : Math.max(8, anchor.top - height - 4)
    }px`;
    menu.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  });

  return (
    <div class={props.classes?.blendPicker ?? styles.blendPicker}>
      <button
        ref={trigger}
        class={props.classes?.blendTrigger ?? styles.blendTrigger}
        aria-label="Layer blend mode"
        aria-haspopup="listbox"
        aria-expanded={open() ? 'true' : 'false'}
        title={current().description}
        onClick={() => setOpen(!open())}
      >
        <BlendPreview mode={current().id} linear={props.linear} />
        <Show when={!props.compact}>
          <span>{current().label}</span>
        </Show>
        <svg style={{ display: props.compact ? 'none' : undefined }} viewBox="0 0 12 12" aria-hidden="true">
          <path d="m3 4.5 3 3 3-3" />
        </svg>
      </button>
      <Show when={open()}>
        <div
          ref={menu}
          popover="auto"
          class={[styles.blendList, props.classes?.blendList]}
          onToggle={(event) => {
            if (event.newState === 'closed') {
              setOpen(false);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              trigger.focus();
            }
          }}
        >
          {props.header?.(() => {
            setOpen(false);
            trigger.focus();
          })}
          <BlendModeGrid
            label="Layer blend modes"
            modes={modes()}
            selected={props.mode}
            linear={props.linear}
            pictures={props.pictures}
            onSelect={choose}
          />
        </div>
      </Show>
    </div>
  );
}

/** The name the picker's button shows for `mode`. */
export function blendModeLabel(mode: GroupBlendMode) {
  return [passThroughMode, ...blendModeCatalog].find((candidate) => candidate.id === mode)?.label ?? mode;
}
