import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createEffect, createSignal, createUniqueId, untrack } from 'solid-js';

/**
 * A menu that lies under the content and is uncovered as the content steps aside: the content shrinks into a dimmed
 * card that draws back off the panel's side, the panel underneath drifts in, and a press on the card, Escape or the
 * trigger close it again. Headless: it returns props for elements the caller declares and styles.
 *
 * ```tsx
 * const menu = createSideMenu();
 * <div {...menu.root}>
 *   <nav {...menu.panel}>…entries…</nav>
 *   <div {...menu.card}>…the page…</div>
 *   <button {...menu.back} />
 *   <button {...menu.trigger}>Menu</button>
 * </div>
 * ```
 *
 * The root must be positioned and fill its box; the panel lies at the root's `side` edge, under the card. Only
 * transforms and the card's width move, so CSS transitions on `transform` and `width` animate every change. Opening
 * moves focus to the panel's first button or link; closing returns it to the trigger if it was inside the panel.
 * Must be created within a Solid owner.
 */
export function createSideMenu(options: { side?: 'left' | 'right'; initiallyOpen?: boolean } = {}) {
  const side = options.side ?? 'right';
  const [open, setOpen] = createSignal(options.initiallyOpen ?? false);
  const [rootElement, setRootElement] = createSignal<HTMLElement>();
  const [panelElement, setPanelElement] = createSignal<HTMLElement>();
  const [triggerElement, setTriggerElement] = createSignal<HTMLElement>();
  const size = createElementSize(rootElement);
  const panelId = createUniqueId();
  const geometry = () => menuGeometry({ width: size.width ?? 0, height: size.height ?? 0 });
  const frame = () => cardFrame({ width: size.width ?? 0, height: size.height ?? 0 }, side, open() ? 1 : 0);
  const close = () => setOpen(false);
  const toggle = () => setOpen((value) => !value);

  createEventListener(
    () => (open() ? window : undefined),
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        close();
      }
    }
  );
  createEffect(
    () => ({ open: open(), panel: panelElement() }),
    ({ open, panel }) => {
      if (open) {
        panel?.querySelector<HTMLElement>('button, a[href]')?.focus({ preventScroll: true });
      } else if (panel?.contains(document.activeElement)) {
        untrack(triggerElement)?.focus({ preventScroll: true });
      }
    }
  );

  return {
    open,
    setOpen,
    toggle,
    close,
    /** For the positioned box everything lies in; `data-open` and `data-covers` let styles follow the state. */
    root: {
      ref: setRootElement,
      get 'data-open'() {
        return open() ? '' : undefined;
      },
      get 'data-covers'() {
        return geometry().covers ? '' : undefined;
      },
      get 'data-side'() {
        return side;
      }
    },
    /** For the content that steps back; inert while the menu is open. */
    card: {
      get style() {
        return { transform: frame().transform, width: frame().width, 'transform-origin': '0 0' };
      },
      get inert() {
        return open();
      }
    },
    /** For a transparent button over the stepped-back card that closes the menu; hidden while closed. */
    back: {
      'aria-label': 'Back',
      onClick: close,
      get hidden() {
        return !open();
      },
      get style() {
        return { transform: frame().transform, width: frame().width, 'transform-origin': '0 0' };
      }
    },
    /** For the panel, a `nav`: its width and its drift in from the edge. */
    panel: {
      ref: setPanelElement,
      id: panelId,
      get inert() {
        return !open();
      },
      get style() {
        const { panel, covers } = geometry();
        const shift = (side === 'right' ? 1 : -1) * panel * (covers ? 1 : drift) * (open() ? 0 : 1);
        return { width: `${panel}px`, transform: `translateX(${shift}px)` };
      }
    },
    /** For the button that opens and closes the menu. */
    trigger: {
      ref: setTriggerElement,
      'aria-controls': panelId,
      onClick: toggle,
      get 'aria-expanded'() {
        return open() ? 'true' : 'false';
      }
    }
  } as const;
}

/**
 * How wide the panel is in a root of `size`, and whether it `covers` the card: a root too narrow to leave the card
 * `minCardRoom` beside the panel gets a panel over the card instead.
 */
export function menuGeometry(size: { width: number; height: number }) {
  const panel = Math.min(maxPanelWidth, size.width * 0.42, size.width - minCardRoom);
  if (panel < minPanelWidth) {
    return { panel: Math.min(maxPanelWidth, size.width), covers: true };
  }

  return { panel, covers: false };
}

/**
 * The card `amount` of the way to open, 0 to 1: it shrinks just enough to leave `margin` above and below, keeps that
 * margin on the side away from the panel and draws its other edge back off the panel, cutting the content rather
 * than squeezing it.
 */
export function cardFrame(size: { width: number; height: number }, side: 'left' | 'right', amount: number) {
  const { width, height } = size;
  if (width <= 0 || height <= 0 || amount === 0) {
    return { transform: 'translate(0px, 0px) scale(1)', width: '100%' };
  }

  const { panel, covers } = menuGeometry(size);
  const gap = margin * amount;
  const scale = (height - gap * 2) / height;
  const shown = covers ? width - gap * 2 : width - gap - panel * amount;
  const cardWidth = Math.min(width, shown / scale);
  const x = side === 'right' ? gap : width - gap - cardWidth * scale;
  return { transform: `translate(${x}px, ${gap}px) scale(${scale})`, width: `${cardWidth}px` };
}

/** The panel's widest and narrowest beside the card, and the least card worth keeping beside it, in CSS pixels. */
const maxPanelWidth = 320;
const minPanelWidth = 90;
const minCardRoom = 140;

/** How far the uncovered panel drifts in from, as a share of its width. */
const drift = 0.12;

/** CSS pixels between the stepped-back card and the root's edges. */
const margin = 10;
