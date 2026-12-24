import type { PsdOpened } from '@app-game/paint-core/protocol';
import { Show } from 'solid-js';
import { NoticeBar } from '../../shared/ui/FloatingBar';
import { SketchIcon } from '../../shared/ui/SketchIcon';

/**
 * Says once after opening a Photoshop document what the drawing does not have of it. Nothing shows for a document that
 * opened whole, which needs no attention.
 */
export function PsdOpenedNotice(props: { opened: PsdOpened; onDismiss: () => void }) {
  return (
    <Show when={openedMessage(props.opened)}>
      {(message) => (
        <NoticeBar label="Photoshop document">
          <span role="status">{message()}</span>
          <button aria-label="Close" onClick={() => props.onDismiss()}>
            <SketchIcon name="close" size={20} />
          </button>
        </NoticeBar>
      )}
    </Show>
  );
}

/** What to tell about `opened`, or undefined when the document opened whole. */
export function openedMessage({ depth, mode, notShown, flattened }: PsdOpened): string | undefined {
  const parts: string[] = [];
  if (depth || mode) {
    parts.push(`Converted from ${[depth && `${depth}-bit`, mode].filter(Boolean).join(' ')} to 8-bit RGB.`);
  }

  if (flattened) {
    parts.push(`${count(flattened, 'special layer')}, such as text, adjustments or effects, became plain pixels.`);
  }

  if (notShown) {
    parts.push(
      `${count(notShown, 'layer')} ${notShown === 1 ? 'has' : 'have'} effects or settings the canvas does not show yet. A saved PSD keeps them.`
    );
  }

  return parts.length ? parts.join(' ') : undefined;
}

function count(amount: number, name: string) {
  return `${amount} ${name}${amount === 1 ? '' : 's'}`;
}
