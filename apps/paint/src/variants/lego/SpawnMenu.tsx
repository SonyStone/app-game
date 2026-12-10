import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import { besideRect, type Point, type Rect } from './board';
import { useGrid } from './grid';
import type { createKits, Kit } from './kits';
import type { LegoServices } from './LegoServices';
import styles from './LegoStudio.module.css';
import { KitTile, partFamilies, PartTile } from './PartsTray';

/**
 * The menu a long press on the bare drawing or on a panel's free cells opens right under the finger, after Blender's
 * Shift+A pie: the families of parts in a ring around the press, and the parts of the chosen one in a card beside
 * it. While the press is still held, sliding toward a family chooses it, as in a marking menu; a tap chooses one too.
 * A tap on a part puts it where the menu was opened, a drag carries it off like one taken from the box.
 *
 * A press outside the menu or Escape closes it.
 */
export function SpawnMenu(props: {
  /** Where the press was, in the editor's pixels, where the ring is drawn. */
  at: Point;
  /** Where the press was on the page (client pixels), which a held press's slide is measured from. */
  pressedAt: Point;
  /** The pointer of the press that opened the menu while it is still down. */
  held?: number;
  /** The editor's size, which the card stays inside. */
  view: { width: number; height: number };
  /** Hides the menu while a part taken from it is carried. */
  hidden: boolean;
  presets: LegoServices['presets']['all'];
  kits: ReturnType<typeof createKits>;
  /** Lifts a new part of `kind`, or a copy of `kit`, from the press `event`. */
  onLift: (event: PointerEvent, kind: string) => void;
  onLiftKit: (event: PointerEvent, kit: Kit) => void;
  onClose: () => void;
  /** Dev-only element hook for semantic tree registration while mounted, cleared with `undefined` on disposal. */
  debugRef?: (element: HTMLElement | undefined) => void;
}) {
  const grid = useGrid();
  const [root, setRoot] = createSignal<HTMLElement>();
  if (paintDebugEnabled) {
    onCleanup(() => props.debugRef?.(undefined));
  }
  const [card, setCard] = createSignal<HTMLElement>();
  const cardSize = createElementSize(card);
  const [chosen, setChosen] = createSignal<string>();
  const [holding, setHolding] = createSignal(untrack(() => props.held !== undefined));
  const families = () => [
    ...partFamilies(props.presets).filter((family) => family.kinds.length > 0),
    { id: kitsTitle, title: kitsTitle, kinds: [] }
  ];
  const family = () => families().find((candidate) => candidate.title === chosen());

  // While the opening press is held, its direction from the center chooses a family.
  createEventListener(window, 'pointermove', (event) => {
    if (!holding() || event.pointerId !== props.held) {
      return;
    }

    const x = event.clientX - props.pressedAt.x;
    const y = event.clientY - props.pressedAt.y;
    if (Math.hypot(x, y) < markDistance) {
      return;
    }

    const step = (Math.PI * 2) / families().length;
    const turn = (Math.atan2(y, x) + Math.PI / 2 + Math.PI * 2 + step / 2) % (Math.PI * 2);
    setChosen(families()[Math.floor(turn / step)]?.title);
  });
  createEventListener(window, ['pointerup', 'pointercancel'], (event) => {
    if (event.pointerId === props.held) {
      setHolding(false);
    }
  });
  createEventListener(
    window,
    'pointerdown',
    (event) => {
      if (!(event.target instanceof Node && root()?.contains(event.target))) {
        props.onClose();
      }
    },
    { capture: true }
  );
  createEventListener(
    window,
    'keydown',
    (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        props.onClose();
      }
    },
    { capture: true }
  );

  const cardPlace = () =>
    besideRect(
      {
        left: props.at.x - ringRadius - grid.cell(),
        top: props.at.y - ringRadius - 16,
        width: ringRadius * 2 + grid.cell() * 2,
        height: ringRadius * 2 + 32
      },
      { width: cardSize.width ?? 0, height: cardSize.height ?? 0 },
      props.view
    );

  return (
    <div
      ref={
        paintDebugEnabled
          ? (element) => {
              setRoot(element);
              props.debugRef?.(element);
            }
          : setRoot
      }
      class={styles.spawn}
      role="dialog"
      aria-label="Add part"
      data-lego-overlay={paintDebugEnabled ? 'spawnMenu' : undefined}
      data-hidden={props.hidden ? '' : undefined}
      data-keeps-panel
    >
      <div class={styles.spawnRing} style={{ left: `${props.at.x}px`, top: `${props.at.y}px` }}>
        <span class={styles.spawnCenter} />
        <For each={families()} keyed={(family) => family.id}>
          {(entry, index) => {
            const angle = () => (index() / families().length) * Math.PI * 2 - Math.PI / 2;
            return (
              <button
                type="button"
                class={styles.spawnFamily}
                aria-pressed={chosen() === entry().title ? 'true' : 'false'}
                style={{
                  left: `${Math.cos(angle()) * ringRadius}px`,
                  top: `${Math.sin(angle()) * ringRadius}px`
                }}
                onPointerEnter={(event) => {
                  if (event.pointerType === 'mouse') {
                    setChosen(entry().title);
                  }
                }}
                onClick={() => setChosen(entry().title)}
              >
                {entry().title}
              </button>
            );
          }}
        </For>
      </div>
      <Show when={family()}>
        {(shown) => (
          <div
            ref={setCard}
            class={styles.spawnCard}
            style={{
              left: `${cardPlace().x}px`,
              top: `${cardPlace().y}px`,
              visibility: cardSize.width ? undefined : 'hidden'
            }}
          >
            <h4>{shown().title}</h4>
            <div class={styles.trayItems}>
              <Show
                when={shown().title !== kitsTitle}
                fallback={
                  <For each={props.kits.kits()} keyed={(kit) => kit.id}>
                    {(kit) => (
                      <KitTile
                        kit={kit()}
                        kits={props.kits}
                        cells={2}
                        onLift={(event) => props.onLiftKit(event, kit())}
                      />
                    )}
                  </For>
                }
              >
                <For each={shown().kinds}>
                  {(kind) => (
                    <PartTile
                      kind={kind}
                      presets={props.presets}
                      compact
                      onLift={(event) => props.onLift(event, kind)}
                    />
                  )}
                </For>
              </Show>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}

/** Client bounds of the ring buttons and open card. Returns null until the menu has layout. */
export function spawnMenuRect(root: HTMLElement | undefined): Rect | null {
  if (!root) {
    return null;
  }

  const boxes = Array.from(root.querySelectorAll(':scope > *, button[aria-pressed]'), (element) =>
    element.getBoundingClientRect()
  ).filter((box) => box.width > 0 && box.height > 0);
  if (!boxes.length) {
    return null;
  }

  const left = Math.min(...boxes.map((box) => box.left));
  const top = Math.min(...boxes.map((box) => box.top));
  const right = Math.max(...boxes.map((box) => box.right));
  const bottom = Math.max(...boxes.map((box) => box.bottom));
  return { left, top, width: right - left, height: bottom - top };
}

const kitsTitle = 'Kits';

/** Distance in CSS pixels from the center to the families' buttons. */
const ringRadius = 76;

/** CSS pixels a held press must slide from the center before its direction chooses a family. */
const markDistance = 36;
