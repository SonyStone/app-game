import { Show } from 'solid-js';
import { isRestartable, isRestorable, type PaintError } from '../../shared/errors';
import { floatingBarPrimary, NoticeBar } from '../../shared/ui/FloatingBar';

/**
 * Alert for the latest failure. A paused renderer offers "Restore renderer"; a stopped engine offers "Restart engine",
 * which reloads the saved drawing; a browser without the required APIs is named as such; a busy editor asks to retry later; other failures only need dismissing.
 */
export function ErrorNotice(props: {
  error: PaintError;
  onRestore: () => void;
  onRestart: () => void;
  onDismiss: () => void;
}) {
  const title = () => {
    if (isRestorable(props.error)) {
      return 'Canvas paused';
    }

    if (isRestartable(props.error)) {
      return 'Drawing engine stopped';
    }

    if (props.error.kind === 'engine' && props.error.code === 'unsupported') {
      return 'This browser cannot run Paint';
    }

    return props.error.kind === 'engine' && props.error.code === 'busy'
      ? 'Paint is busy'
      : 'Could not complete that action';
  };

  return (
    <NoticeBar label={title()} role="alert">
      <span>
        <strong>{title()}</strong>
        {props.error.message}
      </span>
      <Show when={isRestorable(props.error)}>
        <button class={floatingBarPrimary} onClick={() => props.onRestore()}>Restore renderer</button>
      </Show>
      <Show when={isRestartable(props.error)}>
        <button class={floatingBarPrimary} onClick={() => props.onRestart()}>Restart engine</button>
      </Show>
      <button onClick={() => props.onDismiss()}>Dismiss</button>
    </NoticeBar>
  );
}
