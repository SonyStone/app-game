import { documentOperations } from '@app-game/paint-core/operations/document';
import { NavigationPuck } from '@app-game/navigation-puck';
import type { Component } from 'solid-js';
import { For, Show } from 'solid-js';
import type { PaintVariantProps } from '..';
import {
  createPaintSession,
  PaintEditor,
  PaintStage,
  SessionNotices,
  StageGuides,
  StageHint,
  StageOverlays,
  type PaintSession
} from '@app-game/paint/features/session';
import styles from './LayoutStudio.module.css';
import { placementOf, type PageLayout } from './pageLayout';
import { layoutParts, type PartContext } from './parts';

/**
 * A page built in the component canvas's constructor (`PageLayout`), on the drawing session: the drawing fills the
 * screen and the page's parts sit over it where the layout places them. The session's navigation puck opens as in the
 * other variants (Space, V, the right button, the pen's side button). Parts the layout names but `layoutParts` no
 * longer has are left out.
 */
export function LayoutStudio(props: PaintVariantProps & { layout: PageLayout }) {
  const session = createPaintSession();
  const context = sessionContext(session);
  session.commands.createShortcuts({ closePanel: () => false });

  return (
    <PaintEditor session={session} class={styles.editor}>
      <PaintStage session={session}>
        <StageGuides session={session} />
        <Show when={session.document.ready() && session.document.engine.state().tileCount === 0}>
          <StageHint>Pen to draw. Space, the right button or the pen's side button for the view.</StageHint>
        </Show>
        <StageOverlays session={session} />
        <Show when={session.canvas.camera.navigation.center()}>
          <NavigationPuck navigation={session.canvas.camera.navigation} focusTarget={() => session.host.canvas()!} />
        </Show>
      </PaintStage>
      <div class={styles.parts}>
        <For each={props.layout.parts.filter((placed) => layoutParts[placed.part])}>
          {(placed) => (
            <div class={styles.part} style={placementOf(placed, props.layout.screen)}>
              {layoutParts[placed.part]!.render(context)}
            </div>
          )}
        </For>
      </div>
      <SessionNotices session={session} />
    </PaintEditor>
  );
}

/** The layout variant for `layout`, as the variant registry loads it. */
export function layoutPage(layout: PageLayout): Component<PaintVariantProps> {
  return (props) => <LayoutStudio {...props} layout={layout} />;
}

/** What page parts read and change, from the drawing session. Must be created within a Solid owner. */
function sessionContext(session: PaintSession): PartContext {
  const { recentColors } = session.tools;

  return {
    brush: session.tools.current,
    updateBrush: (patch) => session.commands.operators.dispatch('brush.update', patch),
    swapColors: () => session.commands.operators.dispatch('color.swap'),
    recentColors: recentColors.colors,
    rememberColor: recentColors.remember,
    document: session.document.engine.state,
    ready: session.document.ready,
    layer: (action) => session.commands.operators.dispatch(documentOperations.layer.id, action),
    blending: (linear) => session.commands.operators.dispatch(documentOperations.blending.id, { linear }),
    presets: session.tools.library.presets,
    preset: session.tools.brushTools.preset,
    recentPresets: () => [session.tools.brushTools.preset(), ...session.tools.recentPresets.recent(7)],
    usePreset: session.tools.usePreset,
    tool: session.tools.tool,
    chooseTool: session.tools.chooseTool,
    mirrored: () => session.canvas.camera.camera().mirrored,
    toggleMirror: () => session.commands.operators.dispatch('camera.toggleMirror'),
    palette: { open: () => session.host.windows.isOpen('palette'), toggle: () => session.commands.operators.dispatch('window.toggle', { id: 'palette' }) },
    coolorus: session.tools.coolorus,
    wheel: session.tools.colorWheel
  };
}
