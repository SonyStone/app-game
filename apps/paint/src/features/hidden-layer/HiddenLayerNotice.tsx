import { Match, Show, Switch } from 'solid-js';
import { floatingBarPrimary, NoticeBar } from '../../shared/ui/FloatingBar';
import { SketchIcon } from '../../shared/ui/SketchIcon';

/**
 * A notice over the canvas that the active layer cannot be painted on, with a button to show what hides it,
 * and one to close the notice: the layer is hidden, or `hiddenFolder` is, or the active node is a `folder` or an
 * `adjustment`, which offer no button to show.
 */
export function HiddenLayerNotice(props: {
  /** The active layer's or folder's name. */
  name: string;
  /** The active node is a folder. */
  folder?: boolean;
  /** The active node is an adjustment. */
  adjustment?: boolean;
  /** The name of the hidden folder the layer is in. */
  hiddenFolder?: string;
  onShow: () => void;
  onDismiss: () => void;
}) {
  return (
    <NoticeBar label={props.folder ? 'Folder selected' : props.adjustment ? 'Adjustment selected' : 'Hidden layer'}>
      <span>
        <SketchIcon name={props.folder ? 'layers' : props.adjustment ? 'sliders' : 'hidden'} size={18} />
      </span>
      <Switch fallback={<span role="status">“{props.name}” is hidden, so it cannot be painted on.</span>}>
        <Match when={props.folder}>
          <span role="status">“{props.name}” is a folder: select a layer in it to paint.</span>
        </Match>
        <Match when={props.adjustment}>
          <span role="status">“{props.name}” is an adjustment: paint on its mask, or select a layer with pixels.</span>
        </Match>
        <Match when={props.hiddenFolder}>
          {(folder) => (
            <span role="status">
              “{props.name}” is in the hidden folder “{folder()}”, so it cannot be painted on.
            </span>
          )}
        </Match>
      </Switch>
      <Show when={!props.folder && !props.adjustment}>
        <button class={floatingBarPrimary} onClick={() => props.onShow()}>
          {props.hiddenFolder ? 'Show folder' : 'Show layer'}
        </button>
      </Show>
      <button aria-label="Close" onClick={() => props.onDismiss()}>
        <SketchIcon name="close" size={20} />
      </button>
    </NoticeBar>
  );
}
