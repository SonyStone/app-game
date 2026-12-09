import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, createSignal, For, Show } from 'solid-js';
import { paperPresets, type PaperState } from './layerExtras';
import styles from './PrototypeExtension.module.css';

/** The pinned Paper row of the strip, and the popover for its tone and visibility, shown beside it while it is open. */
export function PaperRow(props: {
  paper: () => PaperState;
  set: (patch: Partial<PaperState>) => void;
  wide: boolean;
  interactive: boolean;
}) {
  const [anchor, setAnchor] = createSignal<Element>();

  return (
    <>
      <button
        type="button"
        class={styles.paperBtn}
        data-hidden={!props.paper().visible ? '' : undefined}
        aria-label="Paper settings"
        onClick={(event) => {
          if (props.interactive) {
            const row = event.currentTarget;
            setAnchor((current) => (current ? undefined : row));
          }
        }}
      >
        <span class={styles.paperChip} style={{ background: props.paper().color }} />
        <span>{props.wide ? `Paper · ${props.paper().label}` : 'Paper'}</span>
      </button>
      <Show when={props.interactive ? anchor() : undefined}>
        {(row) => (
          <PaperPopover anchor={row()} paper={props.paper} set={props.set} onClose={() => setAnchor(undefined)} />
        )}
      </Show>
    </>
  );
}

/** Compact popover for choosing the pinned Paper tone and visibility. */
function PaperPopover(props: {
  anchor: Element;
  paper: () => PaperState;
  set: (patch: Partial<PaperState>) => void;
  onClose: () => void;
}) {
  const [element, setElement] = createSignal<HTMLDivElement>();
  const [place, setPlace] = createSignal({ x: 16, y: 16 });

  // The popover is shown beside the row it follows, and hidden again when it or the row goes.
  createEffect(
    () => [element(), props.anchor] as const,
    ([popover, anchor]) => {
      if (!popover) {
        return;
      }

      setPlace(besideAnchor(anchor.getBoundingClientRect()));
      try {
        if (!popover.matches(':popover-open')) {
          popover.showPopover?.();
        }
      } catch {
        // Popover unsupported in jsdom.
      }

      return () => {
        try {
          if (popover.matches(':popover-open')) {
            popover.hidePopover?.();
          }
        } catch {
          // Ignore jsdom popover teardown.
        }
      };
    }
  );

  createEventListener(
    window,
    'pointerdown',
    (event) => {
      const popover = element();
      if (popover && event.target instanceof Element && !popover.contains(event.target)) {
        props.onClose();
      }
    },
    { capture: true }
  );

  return (
    <div
      ref={setElement}
      class={styles.paperPopover}
      popover="manual"
      role="dialog"
      aria-label="Paper settings"
      data-keeps-panel
      style={{ left: `${place().x}px`, top: `${place().y}px` }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div class={styles.popHeader}>
        <h3 class={styles.popTitle}>Paper</h3>
        <button
          type="button"
          class={styles.popToggle}
          aria-pressed={props.paper().visible ? 'true' : 'false'}
          onClick={() => props.set({ visible: !props.paper().visible })}
        >
          {props.paper().visible ? 'Visible' : 'Hidden'}
        </button>
      </div>
      <div class={styles.lightToggleGrid}>
        <For each={paperPresets}>
          {(preset) => (
            <button
              type="button"
              class={styles.lightToggleTile}
              aria-pressed={props.paper().color === preset.color ? 'true' : 'false'}
              onClick={() => props.set({ color: preset.color, label: preset.label, visible: true })}
            >
              {preset.label}
            </button>
          )}
        </For>
      </div>
    </div>
  );
}

/** The popover's width and height in CSS pixels, which `besideAnchor` keeps inside the window. */
const popoverSize = { width: 220, height: 140 };

/** Where the popover goes: right of the anchor if it fits there, else left of it, kept inside the window. */
function besideAnchor(anchor: DOMRect) {
  const view = {
    width: Math.max(320, window.innerWidth || 1024),
    height: Math.max(320, window.innerHeight || 768)
  };
  const margin = 8;
  const right = anchor.right + margin;
  const x = right + popoverSize.width <= view.width - margin ? right : anchor.left - popoverSize.width - margin;
  return {
    x: Math.max(margin, Math.min(x, view.width - popoverSize.width - margin)),
    y: Math.max(margin, Math.min(anchor.top, view.height - popoverSize.height - margin))
  };
}
