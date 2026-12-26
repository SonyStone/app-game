import { TILE_SIZE } from '@app-game/paint-core/brush';
import type { GroupBlendMode } from '@app-game/paint-core/document';
import { createEventListener } from '@solid-primitives/event-listener';
import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show } from 'solid-js';
import { SettingsRow, SettingsRows } from '../../shared/ui/SettingsList';
import { blendModeCatalog, passThroughMode } from './blendModeCatalog';
import { blendPreview } from './blendPreview';
import styles from './LayerControls.module.css';

/**
 * The layer blend mode as a dropdown, as in Photoshop's Layers panel: the button shows the current mode and opens a
 * list of the common modes, and of all of them on demand, each with what it does to two overlapping circles, rendered with the same composite as the
 * canvas, so that a mode can be chosen by its look rather than its name. The list is a plain Settings list
 * (`SettingsRows`): one row per mode with its circles on the row's tile, the current mode on a pill with its tile
 * ringed in the pill's ink; a host colors it through the list's `--settings-list-*` properties on `blendList`. It
 * For a folder it offers Pass Through first. It closes on a choice, Escape or a press outside, window resize or ancestor scroll; the arrow keys, Home and End move
 * through it.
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
  onChange: (mode: GroupBlendMode) => void;
}) {
  const [open, setOpen] = createSignal(false);
  let menu!: HTMLDivElement;
  let trigger!: HTMLButtonElement;
  /** Whether the menu lists every mode rather than the common ones and the current one. */
  const [everything, setEverything] = createSignal(false);
  const modes = () => (props.folder ? [passThroughMode, ...blendModeCatalog] : blendModeCatalog);
  const current = () => modes().find((mode) => mode.id === props.mode) ?? blendModeCatalog[0]!;
  const offered = () => (everything() ? modes() : modes().filter((mode) => mode.common || mode.id === props.mode));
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

  // Listing every mode makes the menu taller, so it is placed again.
  createEffect(
    () => ({ isOpen: open(), everything: everything() }),
    ({ isOpen }) => {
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
    }
  );

  return (
    <div class={props.classes?.blendPicker ?? styles.blendPicker}>
      <button
        ref={trigger}
        class={props.classes?.blendTrigger ?? styles.blendTrigger}
        aria-label="Layer blend mode"
        aria-haspopup="listbox"
        aria-expanded={open() ? 'true' : 'false'}
        title={current().description}
        onClick={() => {
          setEverything(false);
          setOpen(!open());
        }}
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
          <SettingsRows role="listbox" label="Layer blend modes">
            <For each={offered()}>
              {(mode) => (
                <SettingsRow
                  id={mode.id}
                  role="option"
                  label={mode.label}
                  title={mode.description}
                  selected={props.mode === mode.id}
                  tile={<BlendPreview mode={mode.id} linear={props.linear} />}
                  onSelect={() => choose(mode.id)}
                />
              )}
            </For>
          </SettingsRows>
          <Show when={!everything()}>
            <button type="button" class={styles.blendMore} onClick={() => setEverything(true)}>
              All {modes().length} modes
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** One mode's preview, drawn into a canvas again when the document's blending changes; Pass Through's is Normal's. */
export function BlendPreview(props: { mode: GroupBlendMode; linear: boolean }) {
  let canvas!: HTMLCanvasElement;
  createEffect(
    () => blendPreview(props.mode === 'pass-through' ? 'normal' : props.mode, props.linear),
    (pixels) => {
      const context = canvas.getContext('2d');

      if (context) {
        const image = context.createImageData(TILE_SIZE, TILE_SIZE);
        image.data.set(pixels);
        context.putImageData(image, 0, 0);
      }
    }
  );

  return <canvas ref={canvas} width={TILE_SIZE} height={TILE_SIZE} aria-hidden="true" />;
}

/** The name the picker's button shows for `mode`. */
export function blendModeLabel(mode: GroupBlendMode) {
  return [passThroughMode, ...blendModeCatalog].find((candidate) => candidate.id === mode)?.label ?? mode;
}
