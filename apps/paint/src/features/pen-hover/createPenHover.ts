import { createEventListener } from '@solid-primitives/event-listener';
import { getObserver } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { settingsKeys, settingsStore, textSetting } from '../../shared/settings/settingsStore';

/**
 * Whether the browser reports the pen hovering, as it was last seen to. Some tablets have no pen hover at all, and
 * Chrome on Android stops reporting it in a tab once another window covered it (the file chooser, an installed app,
 * the app opening the tab) until a new tab is opened; the pen then shows up only on touching down.
 *
 * `hovers` is `undefined` until the pen first touches down, `false` once it touches down without having hovered
 * since its last lift, and `true` as soon as it hovers again. It is readable at once, also in the same event, so that
 * window listeners created after this one can act on the press that found it out. Listens on the window in the
 * capture phase without stopping anything. Must be created within a Solid owner.
 *
 * `lostContacts` counts the pen's touches in a row without hover since it last hovered, once it is known to hover: 0
 * while the pen hovers, and always 0 for a pen that never did, such as on a tablet without hover. Whether the pen
 * hovers is remembered on this device across pages, as a page loaded into a tab that already lost hover (a reload,
 * a navigation) never sees it hover.
 */
export function createPenHover(
  options: {
    /**
     * Whether hover remembered from earlier pages counts here; defaults to `true`. Pass `false` in a page opened to
     * get hover back: if the pen touches down there before it hovered, the new page did not bring hover back, so the
     * remembered hover is forgotten and the next pages do not count its touches as lost either.
     */
    trustRemembered?: boolean;
  } = {}
) {
  const trustRemembered = options.trustRemembered ?? true;
  const store = createTransactionalStore<{ hovers: boolean | undefined; lostContacts: number }>({
    hovers: undefined,
    lostContacts: 0
  });
  /** The pen hovered since it last lifted, or since this started. */
  let hovered = false;
  /** Hover is remembered on this device. */
  let remembered = settingsStore.read(penHoverSeen);
  /** The pen is known to hover: it hovered in this page, or `remembered` counts here. */
  let everHovered = trustRemembered && remembered;
  const listenerOptions = { capture: true, passive: true };

  createEventListener(
    window,
    ['pointerover', 'pointermove'],
    (event) => {
      if (event.pointerType === 'pen' && event.buttons === 0) {
        hovered = true;
        everHovered = true;
        if (!remembered) {
          remembered = true;
          settingsStore.write(penHoverSeen, true);
        }

        store.transact((draft) => {
          if (draft.hovers !== true) {
            draft.hovers = true;
          }

          if (draft.lostContacts !== 0) {
            draft.lostContacts = 0;
          }
        });
      }
    },
    listenerOptions
  );
  createEventListener(
    window,
    'pointerdown',
    (event) => {
      if (event.pointerType !== 'pen') {
        return;
      }

      store.transact((draft) => {
        if (draft.hovers !== hovered) {
          draft.hovers = hovered;
        }

        if (everHovered && !hovered) {
          draft.lostContacts += 1;
        }
      });

      if (!everHovered && remembered) {
        remembered = false;
        settingsStore.remove(penHoverSeen.key);
      }
    },
    listenerOptions
  );
  createEventListener(
    window,
    ['pointerup', 'pointercancel'],
    (event) => {
      if (event.pointerType === 'pen') {
        hovered = false;
      }
    },
    listenerOptions
  );

  return {
    /** Whether the pen hovers: `undefined` while unknown; see {@link createPenHover}. */
    hovers: () => (getObserver() ? store.state.hovers : store.peek((s) => s.hovers)),
    /** Touches in a row without hover after the pen hovered in this page; see {@link createPenHover}. */
    lostContacts: () => (getObserver() ? store.state.lostContacts : store.peek((s) => s.lostContacts))
  };
}

const penHoverSeen = textSetting(settingsKeys.prefs.penHoverSeen, false, (raw) => raw === 'true', String);
