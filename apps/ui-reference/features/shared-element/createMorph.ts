import { createSignal, onCleanup } from 'solid-js';

/**
 * Local FLIP container transform under a Solid owner. Both elements must stay mounted, share a positioned
 * ancestor, and have measurable layout even when hidden. The panel must use transform-origin: top left.
 * Width sets a uniform scale; clipping changes height without stretching content. The background crossfades.
 * Repeated commands during a morph are ignored. Closing returns focus only when it was inside the panel.
 * Reduced motion or missing Web Animations switches immediately. Disposal cancels all owned animations.
 */
export function createMorph(options: {
  /** Mounted destination with stable layout and a top-left transform origin. */
  panel: () => HTMLElement;
  /** Grid that becomes inert in the caller and fades behind the panel. */
  background: () => HTMLElement;
  /** Details inside the destination that crossfade separately from its container. */
  content: () => HTMLElement;
  /** Focus destination after opening, normally the close button. */
  focusTarget: () => HTMLElement;
}) {
  const [open, setOpen] = createSignal(false);
  const [visible, setVisible] = createSignal(false);
  let source: HTMLElement | undefined;
  let expanded = false;
  let busy = false;
  let disposed = false;
  let animations: Animation[] = [];

  function expand(tile: HTMLElement) {
    if (busy || expanded || disposed) {
      return;
    }

    source = tile;
    run(true);
  }

  function close() {
    if (busy || !expanded || disposed) {
      return;
    }

    run(false);
  }

  function run(opening: boolean) {
    const panel = options.panel();
    const background = options.background();
    if (!source) {
      return;
    }

    const frames = morphFrames(source.getBoundingClientRect(), panel.getBoundingClientRect());
    const restoreFocus = !opening && panel.contains(document.activeElement);
    expanded = opening;
    setOpen(opening);
    setVisible(true);
    background.style.opacity = opening ? '0' : '1';

    const finish = () => {
      busy = false;
      setVisible(opening);
      for (const animation of animations) {
        animation.cancel();
      }

      animations = [];
    };

    // Focus after Solid applies inert and visibility, without a layout frame or timer.
    queueMicrotask(() => {
      if (disposed) {
        return;
      }

      if (opening) {
        options.focusTarget().focus({ preventScroll: true });
      } else if (restoreFocus) {
        source?.focus({ preventScroll: true });
      }
    });

    if (!frames || !panel.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish();
      return;
    }

    busy = true;
    const timing = { duration: 480, easing: 'cubic-bezier(0.2, 0.9, 0.1, 1)', fill: 'both' as const };
    animations = [
      panel.animate(opening ? frames : [...frames].reverse(), timing),
      background.animate([{ opacity: opening ? 1 : 0 }, { opacity: opening ? 0 : 1 }], { duration: 300, fill: 'both' }),
      options
        .content()
        .animate([{ opacity: opening ? 0 : 1 }, { opacity: opening ? 1 : 0 }], { duration: 300, fill: 'both' })
    ];
    void Promise.all(animations.map((animation) => animation.finished)).then(
      () => {
        if (!disposed) {
          finish();
        }
      },
      () => {
        // Cancellation during owner disposal is expected; never write reactive state here.
      }
    );
  }

  onCleanup(() => {
    disposed = true;
    for (const animation of animations) {
      animation.cancel();
    }

    animations = [];
  });

  return { open, visible, expand, close };
}

/** Uniform-width FLIP keyframes, clipping the taller box from its bottom. Zero-sized targets skip animation. */
export function morphFrames(
  tile: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  panel: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>
): Keyframe[] | undefined {
  if (tile.width <= 0 || panel.width <= 0 || panel.height <= 0 || tile.height <= 0) {
    return;
  }

  const scale = tile.width / panel.width;
  const bottom = Math.max(0, panel.height - tile.height / scale);
  return [
    {
      transform: `translate(${tile.left - panel.left}px, ${tile.top - panel.top}px) scale(${scale})`,
      clipPath: `inset(0px 0px ${bottom}px 0px round 8px)`
    },
    { transform: 'translate(0px, 0px) scale(1)', clipPath: 'inset(0px 0px 0px 0px round 8px)' }
  ];
}
