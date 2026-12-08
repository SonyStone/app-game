import { Show } from 'solid-js';
import { paintBuild } from './buildInfo';
import type { createPwa } from './createPwa';

/** Installation, offline status and build identity for the standalone File menu. */
export function PwaControls(props: {
  /** Installation and offline state for this app instance. */
  pwa: ReturnType<typeof createPwa>;
  /** Host styles for status messages and build metadata. */
  classes: { panelNote: string; buildInfo: string };
}) {
  return (
    <>
      <Show when={props.pwa.canInstall()}>
        <button disabled={props.pwa.installing()} onClick={() => void props.pwa.install()}>
          Install Paint
        </button>
      </Show>
      <Show when={props.pwa.homeScreenHint}>
        <p class={props.classes.panelNote}>
          Safari may erase drawings after a week without visits. To keep them, tap Share, then Add to Home Screen.
          The Home Screen app starts empty, so export drawings from here first.
        </p>
      </Show>
      <p class={props.classes.panelNote} role="status">
        {props.pwa.status()}
      </p>
      <Show when={props.pwa.error()}>
        {(error) => (
          <p class={props.classes.panelNote} role="alert">
            {error().message}
          </p>
        )}
      </Show>
      <p class={props.classes.buildInfo} aria-label="App version">
        <span>{paintBuild?.development ? 'Development build' : 'Paint build'}</span>
        <Show when={paintBuild}>
          {(build) => (
            <>
              <time datetime={build().builtAt}>{build().builtAt.slice(0, 19).replace('T', ' ')} UTC</time>
              <span title={build().revision ?? undefined}>
                {build().revision?.slice(0, 7) ?? 'No commit ID'}
                {build().localChanges ? ' · local changes' : ''}
              </span>
            </>
          )}
        </Show>
      </p>
    </>
  );
}
