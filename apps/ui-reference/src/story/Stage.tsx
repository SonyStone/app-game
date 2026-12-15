import { createEventListener } from '@solid-primitives/event-listener';
import { createVisibilityObserver } from '@solid-primitives/intersection-observer';
import { Dynamic, type JSX } from '@solidjs/web';
import { createEffect, createSignal, Errored, For, Loading, Match, Switch, untrack, type Component } from 'solid-js';
import styles from './Stage.module.css';
import { delay, playStory, type FrameTiming, type ModifierKey, type Story, type StoryCursor } from './story';

/**
 * A box that shows a feature's demo and, while `play` is on and the box is wholly on screen, plays its story over it with a
 * drawn pointer. The demo fills the box and is mounted afresh before every run, so each run starts from the same
 * state; with `loop`, runs repeat after a pause. A story that fails, such as one pointing at a part the demo lacks,
 * reports itself in the console and stops; a looping one tries again on a fresh mount and stops after three failures
 * in a row.
 *
 * A person's own press or key inside the stage takes over: the story stops for good and the demo stays as it is. While
 * a story drives, the demo cannot take focus, so a preview never pulls focus from the page around it; the focus goes
 * back where it was.
 *
 * With `preview`, the stage is a gallery tile: it hides every element of the demo marked `data-hint`, such as how-to
 * lines and status readouts, which only the feature page shows.
 *
 * `onFrame` is awaited at every storyboard frame, with when the frame falls; `onEnd` runs after a run that was not
 * stopped.
 */
export function Stage(props: {
  demo: Component;
  story?: Story;
  play: boolean;
  loop?: boolean;
  preview?: boolean;
  onFrame?: (caption: string, timing: FrameTiming) => Promise<void> | void;
  onEnd?: () => void;
  class?: string;
  children?: JSX.Element;
}) {
  const [stage, setStage] = createSignal<HTMLElement>();
  // The run's cleanup clears the cursor, also when the stage itself is disposed, as Replay does.
  const [cursor, setCursor] = createSignal<StoryCursor | undefined>(undefined, { ownedWrite: true });
  const [mount, setMount] = createSignal({});
  const [failed, setFailed] = createSignal(false);
  const [takenOver, setTakenOver] = createSignal(false);
  // A story presses real points, and the browser finds nothing under a point outside the viewport: the story plays only
  // while the whole stage is in view, or, for a stage taller than the viewport, while it fills the viewport's height.
  const visible = createVisibilityObserver(
    stage,
    { initialValue: false, threshold: [0, 0.5, 0.9, 0.98, 1] },
    (entry) =>
      entry.intersectionRatio >= 0.98 || entry.intersectionRect.height >= (entry.rootBounds?.height ?? Infinity) * 0.9
  );
  /** The mount a story has already played on, which must be replaced before the next run. */
  let playedOn: object | undefined;
  /** Whether a story is running now, so the demo's focus changes are the story's, not a person's. */
  let driving = false;
  /** Runs that failed in a row; a looping preview gives up after three. */
  let failures = 0;

  const takeOver = (event: Event) => {
    if (event.isTrusted) {
      setTakenOver(true);
    }
  };
  createEventListener(stage, 'pointerdown', takeOver);
  createEventListener(stage, 'keydown', takeOver);
  createEventListener(stage, 'focusin', (event) => {
    if (!driving) {
      return;
    }

    (event.target as HTMLElement).blur();
    const previous = event.relatedTarget;
    if (previous instanceof HTMLElement && !stage()?.contains(previous)) {
      previous.focus({ preventScroll: true });
    }
  });

  createEffect(
    () => ({
      story: props.story,
      element: stage(),
      on: props.play && visible() && !failed() && !takenOver(),
      mount: mount()
    }),
    ({ story, element, on, mount }) => {
      if (!story || !element || !on) {
        return;
      }

      if (playedOn === mount) {
        setMount({});
        return;
      }

      playedOn = mount;
      const controller = new AbortController();
      const { signal } = controller;
      void (async () => {
        await delay(450, signal);
        driving = true;
        await playStory(story, {
          stage: element,
          signal,
          onCursor: setCursor,
          onFrame: (caption, timing) => props.onFrame?.(caption, timing)
        });
        driving = false;
        failures = 0;
        props.onEnd?.();
        if (props.loop) {
          await delay(1600, signal);
          setCursor(undefined);
          setMount({});
        }
      })().catch((error: unknown) => {
        driving = false;
        if (signal.aborted) {
          return;
        }

        console.error('The story stopped:', error);
        failures += 1;
        if (!props.loop || failures >= 3) {
          setFailed(true);
          return;
        }

        // A looping preview tries again on a fresh mount: a run can trip over a page still settling, such as fonts
        // that load late and move a part; three failures in a row mean the story itself is broken.
        void delay(1600, signal).then(
          () => setMount({}),
          () => undefined
        );
      });

      return () => {
        controller.abort();
        setCursor(undefined);
      };
    }
  );

  return (
    <div ref={setStage} class={[styles.stage, props.class]} data-preview={props.preview ? '' : undefined}>
      {/* A new mount object is a new row, so the demo mounts afresh, and a demo that failed tries again. */}
      <For each={[mount()]}>
        {() => (
          <Errored fallback={(error) => <DemoFailed error={error()} />}>
            <Loading>
              <Dynamic component={props.demo} />
            </Loading>
          </Errored>
        )}
      </For>
      <Pointer cursor={cursor()} />
      {props.children}
    </div>
  );
}

/**
 * What a stage shows when its demo throws or fails to load, so one broken demo leaves the page and the other stages
 * running; the error goes to the console as well.
 */
function DemoFailed(props: { error: unknown }) {
  console.error(
    'The demo failed:',
    untrack(() => props.error)
  );
  return (
    <p class={styles.failed} role="alert">
      The demo failed to load. {props.error instanceof Error ? props.error.message : String(props.error)}
    </p>
  );
}

/**
 * The drawn pointer: an arrow for the mouse, a fingertip for touch, a nib for a pen, the other fingertips of a gesture
 * of several and the names of held modifier keys beside it; hidden without a cursor. It stays mounted, so a cursor
 * cleared while the stage unmounts is never read through a stale `Show`.
 */
function Pointer(props: { cursor: StoryCursor | undefined }) {
  return (
    <svg
      class={styles.pointer}
      data-hidden={props.cursor ? undefined : ''}
      data-kind={props.cursor?.kind}
      data-pressed={props.cursor?.pressed ? '' : undefined}
      style={{ transform: `translate(${props.cursor?.x ?? 0}px, ${props.cursor?.y ?? 0}px)` }}
      aria-hidden="true"
      width="1"
      height="1"
    >
      <Switch>
        <Match when={props.cursor?.kind === 'mouse'}>
          <path class={styles.arrow} d="M0 0 0 17 4.6 12.6 7.6 19.2 11.1 17.6 8.1 11.1 14.2 11.1Z" />
        </Match>
        <Match when={props.cursor?.kind === 'touch'}>
          <circle class={styles.finger} r="13" />
        </Match>
        <Match when={props.cursor?.kind === 'pen'}>
          <circle class={styles.nibRing} r="9" />
          <circle class={styles.nib} r="2.5" />
        </Match>
      </Switch>
      <For each={props.cursor?.others ?? []}>
        {(other) => (
          <circle
            class={styles.finger}
            r="13"
            cx={other.x - (props.cursor?.x ?? 0)}
            cy={other.y - (props.cursor?.y ?? 0)}
          />
        )}
      </For>
      <text class={styles.keys} x="16" y="32">
        {(props.cursor?.keys ?? []).map((key) => keyLabels[key]).join(' ')}
      </text>
    </svg>
  );
}

/** How the drawn pointer names held modifier keys. */
const keyLabels: Record<ModifierKey, string> = { Shift: '⇧ Shift', Control: '⌃ Ctrl', Alt: '⌥ Alt', Meta: '⌘ Cmd' };
