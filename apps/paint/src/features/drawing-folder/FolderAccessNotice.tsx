import { floatingBarPrimary, NoticeBar } from '../../shared/ui/FloatingBar';
import { SketchIcon } from '../../shared/ui/SketchIcon';

/**
 * A notice over the canvas while the browser waits for the user to allow the drawing's folder again, as it
 * may after a restart; until then the parts of the drawing kept only there do not show.
 */
export function FolderAccessNotice(props: { name: string; onAllow: () => void }) {
  return (
    <NoticeBar label="Drawing folder">
      <span>
        <SketchIcon name="hidden" size={18} />
      </span>
      <span role="status">The drawing is kept in “{props.name}”.</span>
      <button class={floatingBarPrimary} onClick={() => props.onAllow()}>
        Allow access
      </button>
    </NoticeBar>
  );
}
