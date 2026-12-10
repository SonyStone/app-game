import { documentOperations } from '@app-game/paint-core/operations/document';
import { NavigationPuck } from '@app-game/navigation-puck';
import { screenToWorld, worldToScreen } from '@app-game/paint-core/camera';
import { createEventListener } from '@solid-primitives/event-listener';
import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Match, Show, Switch } from 'solid-js';
import { SketchIcon } from '@app-game/paint/shared/ui/SketchIcon';
import { AbrViewerDialog } from '@app-game/paint/features/abr';
import { BrushLibraryPanel, maxBrushSize, MixerActions, type PaintTool } from '@app-game/paint/features/brush';
import { BrushSizeGrid } from '@app-game/paint/features/brush-size';
import { ColorPanel, ColorPickerSettings } from '@app-game/paint/features/color';
import { ColorWheel } from '@app-game/paint/features/color-wheel';
import { DeveloperDialog } from '@app-game/paint/features/developer';
import { DrawingFolderControls } from '@app-game/paint/features/drawing-folder';
import { FillPanel } from '@app-game/paint/features/fill';
import { FrameEditor, FramesSection } from '@app-game/paint/features/frames';
import { FreshTabControls } from '@app-game/paint/features/fresh-tab';
import { GradientPanel } from '@app-game/paint/features/gradient';
import { LocalUndoPanel } from '@app-game/paint/features/local-undo';
import { HueTriangle } from '@app-game/paint/features/hue-triangle';
import { HistorySourceControl } from '@app-game/paint/features/layers';
import { LayersPanel } from '../../layers/LayersPanel';
import { LiveBadge, LiveControls, LiveViewer, liveRelayUrl, watchedRoom, watchLink } from '@app-game/paint/features/live';
import { PalmRejectionControls } from '@app-game/paint/features/palm-rejection';
import { PressureCalibrationButton } from '@app-game/paint/features/pressure-calibration';
import { QuickShapeSettings } from '@app-game/paint/features/quickshape';
import { createRadialMenu, RadialMenu, type RadialItem } from '@app-game/paint/features/radial-menu';
import { RecordingControls } from '@app-game/paint/features/recording';
import { SelectionActions } from '@app-game/paint/features/selection';
import {
  createPaintSession,
  PaintEditor,
  PaintStage,
  SessionNotices,
  StageDiagnostics,
  StageGuides,
  StageHint,
  StageOverlays
} from '@app-game/paint/features/session';
import { SymmetryPanel } from '@app-game/paint/features/symmetry';
import { ViewOptionsControls } from '@app-game/paint/features/view-options';
import { createPanelPins } from './createPanelPins';
import { DrawingMenu } from './DrawingMenu';
import styles from './PaintStudio.module.css';
import { panelTitles, StudioPanel, type PanelId } from './StudioPanel';
import { ToolBar } from './ToolBar';
import { ViewControls } from './ViewControls';

/**
 * Paint Studio, the Classic variant: a full-window infinite canvas with on-demand controls; opening panels never
 * resizes the drawing surface. The drawing session supplies the engine, tools and feature controllers; this layout
 * adds the toolbar, the brush and color puck, side panels, the radial menu around the navigation puck and the
 * developer tools.
 */
export function PaintStudio(props: {
  /** Link back to the embedding playground; omitted in the standalone app. */
  experimentsHref?: string;
  /** Host-specific controls shown in the drawing menu. */
  applicationControls?: JSX.Element;
}) {
  // A watch link opens a live viewer instead of the editor.
  const room = watchedRoom(location);
  if (room) {
    return <LiveViewer room={room} url={liveRelayUrl(location, import.meta.env.DEV)} />;
  }

  const [panel, setPanel] = createSignal<PanelId>();
  const session = createPaintSession({ panel });
  const {
    library,
    brushTools: tools,
    current: brush,
    tool,
    mixer,
    uploads,
    presets,
    colorPicker,
    fill,
    gradient,
    colorWheel,
    recentPresets,
    chooseTool,
    choosePreset,
    usePreset,
    canChangeBrush,
    selectionTool,
    paintsWithBrush,
    supportsSymmetry
  } = session.tools;
  const { engine, ready, symmetry, viewOptions, drawingFolder, frames, layerFilter, live, canUpdateSymmetry } = session.document;
  const { selection, camera, transform, localUndo, blockCursor, boundsCorners } = session.canvas;
  const { operators } = session.commands;
  const { size, fullscreen, recorder, developer, palmSettings, penHover, freshTab } = session.host;
  const radial = createRadialMenu({
    center: camera.navigation.center,
    items: radialItems,
    close: camera.navigation.close
  });
  // Recent user presets are listed once the library has read its presets.
  createEffect(
    () => camera.navigation.center() !== undefined,
    (open) => {
      if (open) {
        void library.loadAll();
      }
    }
  );

  const panelPins = createPanelPins();
  // Panels leave the canvas usable: a contact on it closes an unpinned panel and still draws or navigates.
  createEventListener(
    session.host.stage,
    'pointerdown',
    (event) => {
      const open = panel();
      const onCanvas = event.target instanceof HTMLCanvasElement && !event.target.closest('#paint-panel');
      if (open && onCanvas && !panelPins.pinned(open)) {
        setPanel(undefined);
      }
    },
    { capture: true }
  );
  const [abrOpen, setAbrOpen] = createSignal(false);
  const [abrMounted, setAbrMounted] = createSignal(false);
  const [developerOpen, setDeveloperOpen] = createSignal(false);
  /** The active frame shows handles for changing its rectangle; ends when another frame or none becomes active. */
  const [adjustingFrame, setAdjustingFrame] = createSignal<string>();
  /** The control that opened the current panel or dialog; focus returns to it on close. */
  let launcher: HTMLElement | undefined;

  session.commands.createShortcuts({
    closePanel() {
      if (!panel()) {
        return false;
      }

      closePanel();
      return true;
    }
  });

  function togglePanel(next: PanelId, target: HTMLElement) {
    launcher = target;
    camera.navigation.close();
    setPanel(panel() === next ? undefined : next);
  }

  function closePanel() {
    setPanel(undefined);
    launcher?.focus({ preventScroll: true });
  }

  /**
   * Opens the settings of the active tool: the panel of the fill, the gradient or the local undo for them, otherwise
   * the brush panel and its presets.
   */
  function openBrushSettings(target: HTMLElement) {
    if (tool() === 'fill' || tool() === 'gradient' || tool() === 'local-undo') {
      togglePanel(tool() as 'fill' | 'gradient' | 'local-undo', target);
      return;
    }

    void library.loadAll();
    togglePanel('brush', target);
  }

  /** Opens the ABR viewer from the brush panel; focus returns to the brush settings button when it closes. */
  function openAbrViewer() {
    setPanel(undefined);
    camera.navigation.close();
    setAbrMounted(true);
    setAbrOpen(true);
  }

  return (
    <PaintEditor session={session} class={styles.studio}>
      <PaintStage session={session} input={{ puckPicker: radial.picker }}>
        <StageGuides session={session} />
        <Show when={frames.activeFrame()?.id === adjustingFrame() && frames.activeFrame()} keyed>
          {(frame) => (
            <FrameEditor
              frame={frame}
              toScreen={(point) => worldToScreen(point, camera.camera(), size())}
              toDocument={(point) => screenToWorld(point, camera.current(), size())}
              onChange={(rect) => operators.dispatch('frame.edit', { action: 'resize', id: frame.id, rect })}
              size={size()}
              onDone={() => setAdjustingFrame(undefined)}
            />
          )}
        </Show>
        <StageDiagnostics session={session} />
        <Show when={ready() && engine.state().tileCount === 0}>
          <StageHint>Pen to draw. Touch to move.</StageHint>
        </Show>
        <StageOverlays session={session} />
        <Show when={camera.navigation.center()}>
          {(center) => (
            <NavigationPuck navigation={camera.navigation} focusTarget={() => session.host.canvas()!}>
              <RadialMenu
                center={center()}
                items={radialItems()}
                highlighted={radial.highlighted()}
                hidden={camera.navigation.activeAction() !== undefined}
                onChoose={radial.choose}
              />
            </NavigationPuck>
          )}
        </Show>
      </PaintStage>
      <Show when={abrMounted()}>
        <AbrViewerDialog
          open={abrOpen()}
          close={() => {
            setAbrOpen(false);
            launcher?.focus();
          }}
          mixing={brush().mixing}
          onMixingChange={(mixing) => session.commands.operators.dispatch('brush.update', { mixing })}
          onUseBrush={(asset) => {
            session.commands.operators.dispatch('mixer.cancelPick');
            session.commands.operators.dispatch('color.cancelPicker');
            return presets.useBrush(asset);
          }}
        />
      </Show>
      <div class={styles.ui}>
        <span class={styles.saveState} role="status" title={saveStatus[engine.saveState()].title}>
          {ready() ? saveStatus[engine.saveState()].label : 'Preparing drawing…'}
        </span>
        <ViewControls
          fullscreen={fullscreen}
          zoom={camera.camera().zoom}
          angle={camera.camera().angle}
          onZoomBy={(factor) => session.commands.operators.dispatch('camera.zoomBy', { factor })}
          onResetZoom={() => session.commands.operators.dispatch('camera.resetZoom')}
          onResetRotation={() => session.commands.operators.dispatch('camera.resetRotation')}
        />
        <ToolBar
          tool={tool()}
          mirrored={camera.camera().mirrored}
          symmetry={symmetry.symmetry().mode !== 'off'}
          panel={panel()}
          transforming={transform.active()}
          onTransform={() => void operators.dispatch('transform.toggle')}
          onChooseTool={chooseTool}
          onToggleMirror={() => session.commands.operators.dispatch('camera.toggleMirror')}
          onTogglePanel={togglePanel}
        />
        <Show when={selectionTool() && !transform.active()}>
          <SelectionActions
            outline={boundsCorners(selection.summary().bounds)?.map((point) =>
              worldToScreen(point, camera.camera(), size())
            )}
            selected={selection.selected() && !selection.drawing()}
            size={size()}
            disabled={!ready() || selection.drawing()}
            busy={selection.busy()}
            hasClipboard={selection.hasClipboard()}
            onAction={(action) => operators.dispatch(documentOperations.selectionPixels.id, { action })}
            onTransform={() => void operators.dispatch('transform.toggle')}
            onDeselect={() => operators.dispatch('selection.deselect')}
            onSelectAll={() => operators.dispatch('selection.selectAll')}
            onInvert={() => operators.dispatch('selection.invert')}
            onFeather={(radius) => operators.dispatch('selection.feather', { radius })}
            selectionTool={selection.tool()}
            onSelectionTool={(tool) => operators.dispatch('selection.setTool', { tool })}
            mode={selection.mode()}
            onMode={(mode) => operators.dispatch('selection.setMode', { mode })}
            wand={selection.wand()}
            onWand={(patch) => session.commands.operators.dispatch('selection.configureWand', patch)}
            tool={selectionTool()!}
            onTool={chooseTool}
            onFillSelection={() => operators.dispatch('selection.fill')}
          />
        </Show>
        <SessionNotices session={session} />
        <LiveBadge live={live} />
        <div class={styles.doublePuck} aria-label="Brush and color">
          <button
            aria-label="Brush settings"
            title="Brush settings"
            aria-expanded={
              panel() === 'brush' || panel() === 'fill' || panel() === 'gradient' || panel() === 'local-undo'
                ? 'true'
                : 'false'
            }
            aria-controls="paint-panel"
            onClick={(event) => openBrushSettings(event.currentTarget)}
          >
            <SketchIcon
              name={
                tool() === 'fill' || tool() === 'gradient'
                  ? tool() as 'fill' | 'gradient'
                  : tool() === 'local-undo'
                    ? 'localUndo'
                    : tool() === 'eraser'
                      ? 'erase'
                      : brush().engine?.id === 'abr'
                        ? 'brush'
                        : 'draw'
              }
              size={22}
            />
            <small>
              {tool() === 'local-undo'
                ? Math.round(localUndo.settings().size)
                : blockCursor()
                  ? 'Block'
                  : Math.round(brush().size)}
            </small>
          </button>
          <BrushSizeGrid
            size={brush().size}
            max={maxBrushSize(brush())}
            disabled={!paintsWithBrush() || blockCursor() || transform.active() || !canChangeBrush()}
            onPreview={(size) => session.commands.operators.dispatch('brush.update', { size })}
            onPick={(size) => session.commands.operators.dispatch('brush.update', { size })}
          />
          <button
            class={styles.colorLauncher}
            aria-label="Color palette"
            title="Color palette"
            aria-expanded={panel() === 'color' ? 'true' : 'false'}
            aria-controls="paint-panel"
            onClick={(event) => togglePanel('color', event.currentTarget)}
          >
            <span style={{ background: brush().color }} />
          </button>
          <button
            aria-label="Pick color from canvas"
            title="Pick color from canvas · Alt/Option-click"
            aria-pressed={colorPicker.armed() ? 'true' : 'false'}
            onClick={() => {
              if (colorPicker.armed()) {
                session.commands.operators.dispatch('color.cancelPicker');
                return;
              }

              closePanel();
              session.commands.operators.dispatch('color.armPicker');
            }}
          >
            <SketchIcon name="picker" size={22} />
          </button>
        </div>
        <div class={styles.history}>
          <button
            class={styles.floating}
            aria-label="Undo"
            aria-keyshortcuts="Control+Z Meta+Z"
            title="Undo · ⌘/Ctrl Z"
            disabled={!engine.state().canUndo || !ready()}
            onClick={() => operators.dispatch(documentOperations.undo.id)}
          >
            <SketchIcon name="undo" />
          </button>
          <button
            class={`${styles.floating} ${styles.redo}`}
            aria-label="Redo"
            aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z"
            title="Redo · ⌘/Ctrl Shift Z"
            disabled={!engine.state().canRedo || !ready()}
            onClick={() => operators.dispatch(documentOperations.redo.id)}
          >
            <SketchIcon name="undo" />
          </button>
        </div>
        <button
          class={`${styles.menuTrigger} ${styles.floating}`}
          aria-label="Drawing menu"
          title="Drawing menu"
          aria-expanded={panel() === 'file' ? 'true' : 'false'}
          aria-controls="paint-panel"
          onClick={(event) => togglePanel('file', event.currentTarget)}
        >
          <SketchIcon name="tools" />
        </button>
        <button
          class={`${styles.navTrigger} ${styles.floating}`}
          aria-label="Navigation and quick actions"
          title="Navigation and quick actions · hold Space / V / right click or the pen button"
          onClick={() => {
            setPanel(undefined);
            camera.navigation.open();
          }}
        >
          <SketchIcon name="pan" />
        </button>
        <Show when={recorder.status() !== 'idle' || recorder.saved()}>
          <RecordingControls recorder={recorder} />
        </Show>
        <Show when={panel()} keyed>
          {(id) => (
            <StudioPanel
              id={id}
              title={panelTitles[id]}
              pinned={panelPins.pinned(id)}
              onPinnedChange={(pinned) => panelPins.setPinned(id, pinned)}
              onClose={closePanel}
            >
              <Switch>
                <Match when={id === 'symmetry'}>
                  <SymmetryPanel
                    symmetry={symmetry.symmetry()}
                    disabled={!canUpdateSymmetry()}
                    inactive={!supportsSymmetry()}
                    viewCenter={camera.camera()}
                    onChange={(settings) => operators.dispatch('symmetry.configure', settings)}
                  />
                </Match>
                <Match when={id === 'brush'}>
                  <BrushLibraryPanel
                    presets={library.presets()}
                    preset={tools.preset()}
                    changed={(id) => tools.changes(id) !== undefined}
                    brush={brush()}
                    disabled={!ready() || uploads.busy()}
                    onChange={(patch) => session.commands.operators.dispatch('brush.update', patch)}
                    onSelect={(id) => void choosePreset(id)}
                    onReset={(id) => session.commands.operators.dispatch('brush.managePreset', { action: 'reset', id })}
                    onSave={() => session.commands.operators.dispatch('brush.managePreset', { action: 'save' })}
                    onSaveAs={(name, groups) => session.commands.operators.dispatch('brush.managePreset', { action: 'save-as', name, groups })}
                    onRename={(id, name) => session.commands.operators.dispatch('brush.managePreset', { action: 'rename', id, name })}
                    onDelete={(id) => session.commands.operators.dispatch('brush.managePreset', { action: 'delete', id })}
                    sharedSize={tools.sharedSize()}
                    onSharedSizeChange={(shared) => session.commands.operators.dispatch('brush.managePreset', { action: 'shared-size', shared })}
                    onOpenAbr={openAbrViewer}
                    eraser={
                      tool() === 'eraser'
                        ? {
                            mode: tools.eraserMode(),
                            canClear: tools.canClear(),
                            onModeChange: (mode) => session.commands.operators.dispatch('tool.setEraserMode', { mode })
                          }
                        : undefined
                    }
                  />
                  <QuickShapeSettings settings={session.tools.quickShape.settings()} onChange={(patch) => session.commands.operators.dispatch('quickShape.configure', patch)} />
                </Match>
                <Match when={id === 'fill'}>
                  <FillPanel settings={fill.settings()} onChange={(patch) => session.commands.operators.dispatch('fill.configure', patch)} />
                </Match>
                <Match when={id === 'local-undo'}>
                  <LocalUndoPanel
                    settings={localUndo.settings()}
                    onChange={(patch) => session.commands.operators.dispatch('localUndo.configure', patch)}
                    depth={localUndo.depth()}
                    onDepth={(depth) => session.commands.operators.dispatch('localUndo.setDepth', { depth })}
                    open={localUndo.open()}
                    shown={localUndo.shown()}
                    onApply={() => void session.commands.operators.dispatch('localUndo.apply')}
                    onCancel={() => void session.commands.operators.dispatch('localUndo.cancel')}
                  />
                </Match>
                <Match when={id === 'gradient'}>
                  <GradientPanel
                    settings={gradient.settings()}
                    colors={{ foreground: brush().color, background: brush().backgroundColor ?? '#ffffff' }}
                    onChange={(patch) => session.commands.operators.dispatch('gradient.configure', patch)}
                  />
                </Match>
                <Match when={id === 'color'}>
                  <ColorPanel
                    recentColors={session.tools.recentColors}
                    brush={brush()}
                    onChange={(patch) => session.commands.operators.dispatch('brush.update', patch)}
                    alternatives={{
                      chosen: colorWheel.settings().picker,
                      onChoose: (picker) =>
                        colorWheel.update({ picker: picker === 'wheel' || picker === 'triangle' ? picker : 'square' }),
                      options: [
                        {
                          id: 'triangle',
                          label: 'Triangle',
                          render: (control) => (
                            <HueTriangle color={control.color} onChange={control.onChange} onSettle={control.onSettle} />
                          )
                        },
                        {
                          id: 'wheel',
                          label: 'Wheel',
                          render: (control) => (
                            <ColorWheel
                              color={control.color}
                              onChange={control.onChange}
                              onSettle={control.onSettle}
                              settings={colorWheel.settings()}
                              onSettings={colorWheel.update}
                            />
                          )
                        }
                      ]
                    }}
                  />
                  <ColorPickerSettings
                    source={colorPicker.settings.source()}
                    size={colorPicker.settings.size()}
                    onChange={(patch) => session.commands.operators.dispatch('color.configurePicker', patch)}
                  />
                  <div class={styles.fileActions}>
                    <button
                      aria-pressed={session.host.windows.isOpen('palette') ? 'true' : 'false'}
                      onClick={() => session.commands.operators.dispatch('window.toggle', { id: 'palette' })}
                    >
                      Mixing palette
                      <span>{session.host.windows.isOpen('palette') ? 'Close the window' : 'Mix paint in a window'}</span>
                    </button>
                  </div>
                  <Show when={mixer.available()}>
                    <MixerActions
                      disabled={!ready() || engine.commandBusy()}
                      onLoad={() => void session.commands.operators.dispatch('mixer.command', { action: 'load' })}
                      onClean={() => void session.commands.operators.dispatch('mixer.command', { action: 'clean' })}
                      onPick={() => {
                        session.commands.operators.dispatch('mixer.pick');
                        closePanel();
                      }}
                    />
                  </Show>
                </Match>
                <Match when={id === 'layers'}>
                  <FramesSection
                    frames={frames.frames()}
                    active={frames.activeFrame()}
                    disabled={!canUpdateSymmetry()}
                    onActivate={(id) => operators.dispatch('frame.edit', { action: 'activate', id })}
                    onAdd={() => operators.dispatch('frame.edit', { action: 'add' })}
                    onRename={(id, name) => operators.dispatch('frame.edit', { action: 'rename', id, name })}
                    adjusting={adjustingFrame() !== undefined && adjustingFrame() === frames.activeFrame()?.id}
                    onAdjust={(adjusting) => setAdjustingFrame(adjusting ? frames.activeFrame()?.id : undefined)}
                    onGoTo={(id) => operators.dispatch('frame.goTo', { id })}
                    onExport={({ left, top, width, height, name }, format) =>
                      operators.dispatch(documentOperations[format].id, { region: { left, top, width, height }, name: `${name}.${format}` })
                    }
                    onCopyLink={(id) =>
                      navigator.clipboard.writeText(frames.linkTo(id)).then(
                        () => true,
                        () => false
                      )
                    }
                    onRemove={(id) => operators.dispatch('frame.edit', { action: 'remove', id })}
                  />
                  <LayersPanel
                    state={engine.state()}
                    ready={ready()}
                    onAction={(action) => operators.dispatch(documentOperations.layer.id, action)}
                    onLinearBlending={(linear) => operators.dispatch(documentOperations.blending.id, { linear })}
                    filter={{
                      shown: layerFilter.shown,
                      where: frames.activeFrame() ? `in ${frames.activeFrame()!.name}` : 'in view',
                      offScreen: layerFilter.offScreen(),
                      showAll: layerFilter.showAll(),
                      onShowAllChange: layerFilter.setShowAll
                    }}
                  />
                  <HistorySourceControl
                    state={engine.state()}
                    ready={ready()}
                    onChange={(id) => operators.dispatch(documentOperations.historySource.id, { id })}
                  />
                </Match>
                <Match when={id === 'file'}>
                  <DrawingMenu
                    ready={ready()}
                    onOpen={(file) => {
                      operators.dispatch(documentOperations.import.id, { file });
                      closePanel();
                    }}
                    onPlaceImage={(file) => {
                      operators.dispatch('file.placeImage', { file });
                      closePanel();
                    }}
                    onSave={() => {
                      operators.dispatch(documentOperations.download.id);
                      closePanel();
                    }}
                    onExportPng={() => {
                      operators.dispatch(documentOperations.png.id);
                      closePanel();
                    }}
                    onExportPsd={() => {
                      operators.dispatch(documentOperations.psd.id);
                      closePanel();
                    }}
                    onResetView={() => {
                      session.commands.operators.dispatch('camera.reset');
                      closePanel();
                    }}
                    onDeveloper={() => {
                      closePanel();
                      setDeveloperOpen(true);
                    }}
                    folderControls={<DrawingFolderControls folder={drawingFolder} ready={ready()}
                      onAction={(action) => operators.dispatch(documentOperations.folder.id, { action })}
                    />}
                    liveControls={
                      <LiveControls live={live} link={(watched) => watchLink(location, watched)} ready={ready()} />
                    }
                    pressureCalibration={
                      <PressureCalibrationButton
                        calibrated={!!session.host.pressureCalibration.calibration()}
                        onOpen={() => {
                          closePanel();
                          session.commands.operators.dispatch('window.open', { id: 'pressure' });
                        }}
                      />
                    }
                    viewOptions={
                      <ViewOptionsControls settings={viewOptions.settings()} onChange={(patch) => session.commands.operators.dispatch('view.configure', patch)} />
                    }
                    palmRejection={
                      <PalmRejectionControls
                        settings={palmSettings.settings()}
                        penHovers={penHover.hovers()}
                        onChange={palmSettings.update}
                      />
                    }
                    penHover={
                      session.host.nativeShell.active ? undefined : (
                        <FreshTabControls auto={freshTab.auto()} onChange={freshTab.setAuto} />
                      )
                    }
                    applicationControls={props.applicationControls}
                    experimentsHref={props.experimentsHref}
                  />
                </Match>
              </Switch>
            </StudioPanel>
          )}
        </Show>
      </div>      <Show when={developerOpen()}>
        {(_open) => {
          engine.subscribeTelemetry();
          return (
            <DeveloperDialog
              settings={developer}
              ready={ready()}
              workerEnabled={engine.mode() === 'worker'}
              switching={engine.switching()}
              metrics={engine.metrics()}
              onWorkerEnabledChange={(enabled) => session.commands.operators.dispatch('document.setWorkerEnabled', { enabled })}
              onRecordInput={
                import.meta.env.DEV
                  ? () => {
                      setDeveloperOpen(false);
                      recorder.start();
                    }
                  : undefined
              }
              close={() => {
                setDeveloperOpen(false);
                launcher?.focus({ preventScroll: true });
              }}
            />
          );
        }}
      </Show>
    </PaintEditor>
  );

  /**
   * Actions of the radial menu around the navigation puck, by clock position: tools along the top, undo and redo at
   * the sides, the color picker and the three most recently used brush presets along the bottom.
   */
  function radialItems(): RadialItem[] {
    const toolItem = (id: PaintTool, label: string, icon: RadialItem['icon'], slot: number): RadialItem => ({
      id,
      label,
      icon,
      slot,
      active: tool() === id,
      run: () => chooseTool(id)
    });
    const presets = recentPresets.recent(3).map((id, index): RadialItem => {
      const name = library.find(id)?.name ?? '';
      return {
        id: `preset:${id}`,
        label: `Brush preset: ${name}`,
        text: initials(name),
        // The most recent preset sits at the bottom, the next ones beside it.
        slot: [6, 5, 7][index]!,
        disabled: !canChangeBrush(),
        run: () => usePreset(id)
      };
    });

    return [
      toolItem('brush', 'Brush', 'draw', 0),
      toolItem('eraser', 'Eraser', 'erase', 1),
      toolItem('local-undo', 'Local undo', 'localUndo', 2),
      {
        id: 'redo',
        label: 'Redo',
        icon: 'redo',
        slot: 3,
        disabled: !engine.state().canRedo || !ready(),
        run: () => operators.dispatch(documentOperations.redo.id)
      },
      ...presets,
      { id: 'picker', label: 'Pick color from canvas', icon: 'picker', slot: 8, run: () => session.commands.operators.dispatch('color.armPicker') },
      {
        id: 'undo',
        label: 'Undo',
        icon: 'undo',
        slot: 9,
        disabled: !engine.state().canUndo || !ready(),
        run: () => operators.dispatch(documentOperations.undo.id)
      },
      {
        id: 'transform',
        label: transform.active() ? 'Apply transform' : 'Transform',
        icon: 'move',
        slot: 10,
        active: transform.active(),
        run: () => void operators.dispatch('transform.toggle')
      },
      toolItem('lasso', 'Lasso', 'lasso', 11)
    ];
  }
}

/** Up to three letters naming a preset in the radial menu: the initials of its words, or the start of one word. */
function initials(name: string) {
  const words = name.split(/[\s_-]+/).filter(Boolean);
  return (words.length > 1 ? words.map((word) => word[0]).join('') : (words[0] ?? '')).slice(0, 3).toUpperCase();
}

/** Save indicator text for each engine save state. */
const saveStatus = {
  saved: { label: 'Saved', title: 'Saved on this device' },
  saving: { label: 'Saving…', title: 'Writing completed changes to this device' },
  unsaved: { label: 'Unsaved changes', title: 'Changes are saved automatically after the stroke finishes' }
} as const;
