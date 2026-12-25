import { flush, latest, onCleanup, untrack, type Accessor } from 'solid-js';
import type { PaintTool } from '../brush';

/**
 * Lends a tool for as long as its key or button is held, as Photoshop's spring-loaded keys do: `borrow` remembers the
 * tool in use, the caller then chooses another, and once it is let go the tool in use before comes back, provided that
 * a pen or mouse drew on the canvas meanwhile. Held without drawing, the choice stays, as after a tap.
 *
 * The tool, the preset it draws with and the clear color come back; settings changed meanwhile stay changed, and so does
 * a tool or brush chosen after the first stroke, which is a choice of its own. One loan runs at a time. Must be created within a Solid owner, which ends the loan with it.
 */
export function createToolLoan(options: {
  /** The element whose contacts draw. */
  stage: Accessor<HTMLElement | undefined>;
  tool: Accessor<PaintTool>;
  /** The preset the tool in use draws with. */
  preset: Accessor<string>;
  paintsClear: Accessor<boolean>;
  /** Whether an edit made of several contacts, such as a polygon selection, is still open: its tool then stays. */
  unfinished: () => boolean;
  dispatch: (operator: string, params: unknown) => unknown;
}) {
  let current: AbortController | undefined;
  onCleanup(() => current?.abort());

  return {
    /**
     * Remembers the tool in use and starts a loan; undefined while another runs. A loan may start with the contact that
     * is about to draw with the borrowed tool, `drawing`: undefined, then, for a contact that does not draw.
     */
    borrow(drawing?: PointerEvent): ToolLoan | undefined {
      if (current || (drawing && !draws(drawing))) {
        return undefined;
      }

      const listening = new AbortController();
      current = listening;
      const before = inUse();
      let contact = drawing?.pointerId;
      let drew = drawing !== undefined;
      /** What the control lent, as the first stroke found it. */
      let lent: ReturnType<typeof inUse> | undefined;
      /** The control was let go, or will not tell: the tool goes back after the contact that draws. */
      let returning = false;
      let lapse: ReturnType<typeof setTimeout> | undefined;
      const { signal } = listening;
      const end = () => {
        clearTimeout(lapse);
        listening.abort();
        current = undefined;
      };
      const giveBack = () => {
        end();
        const { tool, preset, clear } = inUse();
        const chosen = lent && (tool !== lent.tool || preset !== lent.preset || clear !== lent.clear);
        if (drew && !chosen && !options.unfinished()) {
          restore(before);
        }
      };

      signal.addEventListener('abort', () => clearTimeout(lapse));
      window.addEventListener(
        'pointerdown',
        (event) => {
          if (draws(event)) {
            clearTimeout(lapse);
            contact = event.pointerId;
            drew = true;
            lent ??= inUse();
          }
        },
        { capture: true, signal }
      );
      for (const type of ['pointerup', 'pointercancel'] as const) {
        window.addEventListener(
          type,
          (event) => {
            if (event.pointerId !== contact) {
              return;
            }

            contact = undefined;
            // A loan that began with this contact had not been taken up yet when it came down.
            lent ??= inUse();
            if (returning) {
              // Once the canvas has ended the stroke, which it does on this very event.
              lapse = setTimeout(giveBack);
            }
          },
          { capture: true, signal }
        );
      }

      return {
        giveBack(always = false) {
          returning = true;
          drew ||= always;
          if (contact === undefined) {
            giveBack();
          }
        },
        lose() {
          const over = () => (drew ? giveBack() : end());
          const wait = (time: number) => {
            clearTimeout(lapse);
            lapse = setTimeout(over, time);
          };
          wait(arrivesWithin);
          for (const type of ['pointermove', 'pointerdown'] as const) {
            window.addEventListener(
              type,
              (event) => {
                if (event.pointerType !== 'touch') {
                  clearTimeout(lapse);
                }
              },
              { capture: true, signal }
            );
          }

          // A pen going out of its range, or off a screen that senses none, leaves for no other element.
          window.addEventListener(
            'pointerout',
            (event) => {
              if (event.pointerType !== 'touch' && !event.relatedTarget) {
                wait(awayFor);
              }
            },
            { capture: true, signal }
          );
        },
        keep: end
      };
    }
  };

  /** Whether `event` starts drawing: a finger on the canvas moves the view. */
  function draws(event: PointerEvent) {
    return event.pointerType !== 'touch' && event.target instanceof Node && !!options.stage()?.contains(event.target);
  }

  function inUse() {
    return untrack(() => ({
      tool: latest(options.tool),
      preset: latest(options.preset),
      clear: latest(options.paintsClear)
    }));
  }

  function restore(before: ReturnType<typeof inUse>) {
    if (inUse().tool !== before.tool) {
      options.dispatch('tool.choose', { tool: before.tool });
      flush();
    }

    if (inUse().preset !== before.preset) {
      options.dispatch('brush.selectPreset', { id: before.preset, slot: before.tool === 'eraser' ? 'eraser' : 'brush' });
      flush();
    }

    if (inUse().clear !== before.clear) {
      options.dispatch('color.setClear', { on: before.clear });
    }
  }
}

/** A tool in use only while its control is held. */
export type ToolLoan = {
  /**
   * The control was let go: the tool in use before comes back, after a stroke still being drawn. With `always` it does
   * so even if nothing was drawn, for a control that chooses nothing by itself.
   */
  giveBack: (always?: boolean) => void;
  /**
   * The system took the control's touch away, as Android does where a pen comes near: nothing will tell when the finger
   * lifts. The loan then lasts for as long as the pen stays near, through all its strokes, and ends once it is gone.
   */
  lose: () => void;
  /** Ends the loan and leaves the borrowed tool in use. */
  keep: () => void;
};

/** Milliseconds a pen that made the system take the control's touch away has to show itself to the page. */
const arrivesWithin = 2000;

/** Milliseconds a pen is out of range before it counts as gone: longer than the lift between two strokes. */
const awayFor = 500;
