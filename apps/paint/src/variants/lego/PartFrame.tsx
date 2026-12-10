import { createVisibilityObserver } from '@solid-primitives/intersection-observer';
import type { JSX } from '@solidjs/web';
import { createSignal, Errored, Show, useContext, type Accessor } from 'solid-js';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import type { Span } from './board';
import { useGrid } from './grid';
import { LegoServicesContext } from './LegoServices';
import styles from './LegoStudio.module.css';
import { partDefinition } from './parts';
import type { PartBinding, PartMode, Popup } from './parts/definition';
import { fits, type TextStyle } from './textFit';

/**
 * Common host for board parts, ghosts, box/kit previews, chooser looks and popups. Owns failure isolation and mode,
 * never the session. Edit keeps its view mounted and inert. Preview bindings are read-only and mounted only while
 * near the viewport; offscreen subtrees are disposed and remounted on re-entry. Carried previews mount immediately.
 *
 * Preview may read state and request cacheable rendering through the shared preview service. Rendering must not
 * change app/document state, and pending results must be cancelled or ignored on disposal or invisibility.
 * Preview must not run commands, acquire document-engine resources such as layerThumbnails.want, start timers or
 * subscriptions that mutate app state, or write storage/preferences. Only bindings read the services context.
 */
export function PartFrame(props: {
  kind?: string;
  span?: Span;
  look?: string;
  mode?: PartMode;
  /** Mounts carried previews immediately, without waiting for visibility observation. */
  immediate?: boolean;
  missing?: boolean;
  popup?: boolean;
  onPopup?: (anchor: Element, popup: Popup) => void;
  onOpen?: (anchor: Element) => void;
  /** Owned panel state, resolved by the board rather than the document services. */
  open?: boolean;
  /** The name the part shows in place of its own; see `PartBinding`'s `label`. */
  label?: string;
  onDone?: () => void;
  /**
   * More classes for the host, such as `.content`, with which the frame itself fills its tile edge to edge instead of
   * sitting in a wrapper that does.
   */
  class?: string;
  children?: JSX.Element;
}) {
  const grid = useGrid();
  const [element, setElement] = createSignal<HTMLElement>();

  return (
    <div
      ref={setElement}
      class={[styles.partFrame, props.class]}
      data-part-kind={props.kind}
      data-mode={props.mode ?? 'live'}
      inert={props.mode === 'edit' || props.mode === 'preview' || undefined}
      // `inert` blocks interaction in browsers, but DOM-based role queries (e.g. Playwright `getByRole`) still traverse inert subtrees without `aria-hidden`.
      aria-hidden={props.mode === 'edit' ? 'true' : undefined}
    >
      <Errored
        fallback={(_error, reset) => (
          <button
            type="button"
            class={styles.brokenPart}
            aria-label={`Broken part: ${props.kind ?? 'Part'}. Retry`}
            title={`${props.kind ?? 'Part'} failed. Tap to retry.`}
            onClick={reset}
          >
            <Show
              when={
                !props.span ||
                (grid.length(props.span.rows) >= 3 * brokenLine &&
                  ['Broken part', props.kind ?? '', 'Retry'].every((line) =>
                    fits(line, brokenStyle, grid.length(props.span!.columns) - 4)
                  ))
              }
              fallback={<SketchIcon name="reset" />}
            >
              <span>Broken part</span>
              <span>{props.kind}</span>
              <span>Retry</span>
            </Show>
          </button>
        )}
      >
        <Show when={props.mode === 'preview' && !props.immediate} fallback={props.children ?? <Binding {...props} />}>
          <VisiblePreview element={element}>{props.children ?? <Binding {...props} />}</VisiblePreview>
        </Show>
      </Errored>
    </div>
  );
}

/** Keeps observing the host while its expensive subtree is disposed, then remounts it on re-entry. */
function VisiblePreview(props: { element: Accessor<HTMLElement | undefined>; children: JSX.Element }) {
  const visible = createVisibilityObserver(props.element, { initialValue: false, rootMargin: '96px' });

  return <Show when={visible()}>{props.children}</Show>;
}

/** Runs a definition under the mounted frame owner; only this boundary receives app capabilities. */
function Binding(props: Parameters<typeof PartFrame>[0]) {
  const grid = useGrid();
  const services = useContext(LegoServicesContext);
  const definition = () => (props.missing ? undefined : partDefinition(props.kind ?? ''));
  const runGuarded = (command: () => unknown) => {
    try {
      const result = command();
      if (result instanceof Promise) {
        void result.catch((cause: unknown) => services.operators.reportError(cause));
      }
    } catch (cause) {
      services.operators.reportError(cause);
    }
  };
  const frame: PartBinding = {
    get width() {
      return grid.length(frame.span.columns);
    },
    get height() {
      return grid.length(frame.span.rows);
    },
    get kind() {
      return props.kind ?? '';
    },
    get span() {
      return props.span ?? { columns: 1, rows: 1 };
    },
    get look() {
      return props.look ?? definition()?.looks?.auto(grid.room(frame.span)) ?? '';
    },
    get mode() {
      return props.mode ?? 'live';
    },
    command:
      (command) =>
      (...args) => {
        if (frame.mode === 'live') {
          runGuarded(() => command(...args));
        }
      },
    onPopup: (anchor, popup) => {
      if (frame.mode === 'live') {
        runGuarded(() => props.onPopup?.(anchor, popup));
      }
    },
    get open() {
      return props.open ?? false;
    },
    get label() {
      return props.label;
    },
    onOpen: (anchor) => {
      if (frame.mode === 'live') {
        runGuarded(() => props.onOpen?.(anchor));
      }
    },
    onDone: () => {
      if (frame.mode === 'live') {
        runGuarded(() => props.onDone?.());
      }
    }
  };

  return (
    <Show when={definition()} keyed fallback={<MissingPart kind={frame.kind} span={frame.span} />}>
      {(found) => found.render(services, frame, props.popup)}
    </Show>
  );
}

/** Retains a tile for an unavailable kind or malformed stored record. */
export function MissingPart(props: { kind: string; span?: Span }) {
  const grid = useGrid();
  return (
    <span
      class={styles.brokenPart}
      role="img"
      aria-label={`Missing part: ${props.kind}`}
      title={`Missing part: ${props.kind}`}
    >
      ?
      <Show when={!props.span || fits(props.kind, brokenStyle, grid.length(props.span.columns) - 4)}>
        <span>{props.kind}</span>
      </Show>
    </span>
  );
}

/** How `.brokenPart` sets its lines: 10 px type, 2 px padding, and the height a line takes with its gap. */
const brokenStyle: TextStyle = { size: 10 };
const brokenLine = 15;
