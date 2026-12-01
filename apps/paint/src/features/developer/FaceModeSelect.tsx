import { createEventListener } from '@solid-primitives/event-listener';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import type { DeveloperSettings, FaceMode } from './createDeveloperSettings';
import styles from './FaceModeSelect.module.css';

/**
 * Custom styled dropdown for selecting how the drawing engine presents LEGO part faces on this device. Shows a clear
 * description for each rendering mode inside the menu and keeps `Escape` scoped to closing the dropdown when open.
 */
export function FaceModeSelect(props: {
  settings: Pick<DeveloperSettings, 'faceMode' | 'setFaceMode'>;
  /** Surface color scheme behind the control; defaults to `'light'`. */
  tone?: 'dark' | 'light';
}) {
  const [open, setOpen] = createSignal(false);
  const labelId = createUniqueId();
  const listboxId = createUniqueId();
  let rootRef: HTMLDivElement | undefined;
  let triggerRef: HTMLButtonElement | undefined;

  const current = () => faceModeOptions.find((option) => option.value === props.settings.faceMode()) ?? faceModeOptions[0]!;

  const choose = (value: FaceMode) => {
    props.settings.setFaceMode(value);
    setOpen(false);
    triggerRef?.focus();
  };

  createEventListener(
    () => (open() ? document : undefined),
    'pointerdown',
    (event) => {
      if (rootRef && !rootRef.contains(event.target as Node)) {
        setOpen(false);
      }
    },
    true
  );

  createEventListener(
    () => (open() ? document : undefined),
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef?.focus();
      }
    },
    true
  );

  const onTriggerKeyDown = (event: KeyboardEvent) => {
    const index = faceModeOptions.findIndex((option) => option.value === props.settings.faceMode());
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open()) {
        setOpen(true);
        return;
      }

      const next = faceModeOptions[(index + 1) % faceModeOptions.length]!;
      props.settings.setFaceMode(next.value);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open()) {
        setOpen(true);
        return;
      }

      const prev = faceModeOptions[(index - 1 + faceModeOptions.length) % faceModeOptions.length]!;
      props.settings.setFaceMode(prev.value);
    }
  };

  return (
    <div ref={rootRef} class={styles.root} data-tone={props.tone ?? 'light'}>
      <div class={styles.header}>
        <span id={labelId} class={styles.label}>
          Part rendering
        </span>
        <p class={styles.hint}>Controls how live GPU-powered LEGO parts (such as View overview) are drawn.</p>
      </div>
      <button
        ref={triggerRef}
        type="button"
        class={styles.trigger}
        aria-labelledby={labelId}
        aria-haspopup="listbox"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={listboxId}
        onClick={() => setOpen((was) => !was)}
        onKeyDown={onTriggerKeyDown}
      >
        <span class={styles.triggerBody}>
          <span class={styles.titleRow}>
            <span class={styles.title}>{current().label}</span>
            <span class={styles.badge}>{current().badge}</span>
          </span>
          <span class={styles.summary}>{current().summary}</span>
        </span>
        <svg class={styles.chevron} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M4 6l4 4 4-4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <Show when={open()}>
        <div id={listboxId} class={styles.menu} role="listbox" aria-labelledby={labelId}>
          <For each={faceModeOptions}>
            {(option) => {
              const selected = () => props.settings.faceMode() === option.value;
              return (
                <button
                  type="button"
                  role="option"
                  class={styles.option}
                  aria-selected={selected() ? 'true' : 'false'}
                  onClick={() => choose(option.value)}
                >
                  <span class={styles.optionText}>
                    <span class={styles.titleRow}>
                      <span class={styles.title}>{option.label}</span>
                      <span class={styles.badge}>{option.badge}</span>
                    </span>
                    <p class={styles.description}>{option.description}</p>
                  </span>
                  <Show when={selected()}>
                    <svg class={styles.check} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                      <path
                        d="M3.5 8.5l3 3 6-6.5"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </Show>
                </button>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** Descriptions for each device-local LEGO part rendering mode. */
const faceModeOptions: readonly {
  value: FaceMode;
  label: string;
  badge: string;
  summary: string;
  description: string;
}[] = [
  {
    value: 'dom',
    label: 'DOM (HTML/CSS)',
    badge: 'Default',
    summary: 'Standard browser UI without live GPU faces',
    description:
      'Draws parts as ordinary HTML/CSS. Most reliable and clips cleanly under popups, but cannot render live WebGPU engine textures directly inside parts.'
  },
  {
    value: 'gpu-canvas',
    label: 'GPU canvas per face',
    badge: 'Best for 3–5 parts',
    summary: 'Own WebGPU canvas per live part, exact clipping',
    description:
      'Gives each live GPU part its own OffscreenCanvas in the drawing worker. Clean rounded corners and overlap handling; best when only a few live GPU parts are visible.'
  },
  {
    value: 'gpu-overlay',
    label: 'Shared GPU overlay',
    badge: 'Fastest for many parts',
    summary: 'Single WebGPU pass over the UI, lightest main thread',
    description:
      'Draws all live GPU parts in one shared transparent canvas pass. Lightest on the main thread when many GPU parts are on screen, though overlap clipping is approximate.'
  }
];
