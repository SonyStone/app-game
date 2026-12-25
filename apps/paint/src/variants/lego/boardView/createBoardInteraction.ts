import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { makeTimer } from '@solid-primitives/timer';
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import type { PaintSession } from '../../../features/session';
import { jsonSetting, settingsKeys, settingsStore, textSetting } from '../../../shared/settings/settingsStore';
import {
  findPart,
  newId,
  panelPadding,
  partData,
  partsBounds,
  pruneOwned,
  viewFraction,
  type Point,
  type Span
} from '../board';
import { useGrid } from '../grid';
import { nameKit } from '../kitNames';
import { kitOf, unpackKit, type createKits, type Kit } from '../kits';
import { boundsOf, safeArea } from '../layout';
import { currentKind, kindLabel, partDefaultSpan, partDefinition, partLooks, partStretch } from '../parts';
import type { CatalogTarget } from '../PartsTray';
import { withoutPenMenu } from '../penMenu';
import { openChain, visiblePanels, type VisiblePanelEntry } from '../windows';
import type { BoardStore, WorkspaceControls } from '../workspaces';
import {
  bandRect,
  bandSelection,
  clampEditBar,
  computeGrabOffset,
  distanceTo,
  hit,
  insideRect,
  overlap,
  resizeHandle
} from './boardGeometry';
import {
  grabBlock,
  landing,
  selectedBlock,
  tapDistance,
  without,
  type Cargo,
  type Gesture,
  type Scene
} from './boardInteraction';

/** Reactive inputs for `createBoardInteraction`, reading live props via accessors. */
export type BoardInteractionOptions = {
  board: BoardStore;

  /** A switch of the active workspace drops the drag, the selection, the spawn menu and every running wait. */
  workspaces: () => WorkspaceControls | undefined;
  kits: ReturnType<typeof createKits>;
  session: {
    host: Pick<PaintSession['host'], 'size'>;
    tools: Pick<PaintSession['tools'], 'library' | 'current'>;
  };

  /** Leaving edit mode clears the selection, the spawn menu and the Edit bar. */
  editing: () => boolean;
  catalog: () => CatalogTarget | undefined;
  openPanel: () => string | undefined;
  onOpenPanel: (owner: string | undefined) => void;

  /** Where the pen menu is open, in board pixels, and closing it. */
  penMenu?: () => Point | undefined;
  onClosePenMenu?: () => void;

  /** Whether the board is hidden while it is used; a part carried in from elsewhere shows it. */
  zen?: () => boolean;
  onCloseCatalog: () => void;
};

/** Own the single active pointer. Only a release, keyboard command or toolbar action writes the board. */
export function createBoardInteraction(options: BoardInteractionOptions) {
  const grid = useGrid();
  const [layer, setLayer] = createSignal<HTMLElement>();
  const [surface, setSurface] = createSignal<HTMLElement>();
  const [discardZone, setDiscardZone] = createSignal<HTMLElement>();
  const [editBar, setEditBar] = createSignal<HTMLElement>();
  const measured = createElementSize(editBar);

  function view() {
    const rect = layer()?.getBoundingClientRect();

    return { ...options.session.host.size(), left: rect?.left ?? 0, top: rect?.top ?? 0 };
  }

  function overlay() {
    const rect = layer()?.parentElement?.getBoundingClientRect();

    return { x: rect?.left ?? 0, y: rect?.top ?? 0 };
  }

  const shown = options.board.board;
  /** Every panel in its place, those Zen mode hides included, so that a part lands clear of them. */
  const laidOut = createMemo(() =>
    visiblePanels(
      grid.pitch(),
      shown(),
      options.openPanel(),
      options.editing(),
      options.session.host.size(),
      partStretch,
      options.penMenu?.()
    )
  );
  const chain = createMemo(() => openChain(shown(), options.openPanel()));
  const scene = (): Scene => ({
    board: options.board.latest(),
    entries: laidOut(),
    view: view(),
    pitch: grid.pitch(),
    editing: options.editing()
  });
  const workspace = createMemo(() => [options.editing(), options.workspaces()?.active()].join('/'));
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(() => {
    void workspace();
    return new Set<string>();
  });
  const [spawn, setSpawn] = createSignal<{ at: Point; held?: number } | undefined>(() => {
    void workspace();
    return undefined;
  });
  const [drag, setDrag] = createSignal<Gesture>();
  const previewDrag = createMemo(() => (drag()?.carried ? drag() : undefined));
  const visible = createMemo(() =>
    options.zen?.() && !options.editing() && !previewDrag() ? laidOut().filter((entry) => entry.called) : laidOut()
  );
  const band = createMemo(() => {
    const d = previewDrag();
    return d?.type === 'select' ? bandRect(d.start, d.point) : undefined;
  });
  const selection = createMemo(() => (band() ? bandSelection(visible(), band()!) : selected()));
  const sizable = createMemo(() => {
    if (!options.editing() || previewDrag() || selection().size !== 1) {
      return;
    }

    const id = [...selection()][0]!;
    const entry = visible().find((e) => e.frame.tiles.has(id));
    const part = entry?.panel.parts.find((p) => p.id === id);

    if (entry && part) {
      const tile = entry.frame.tiles.get(id)!;
      const v = view();
      const stretched =
        !entry.panel.owner &&
        !entry.panel.floating &&
        partStretch(part.kind) === 'rows' &&
        (Math.abs(tile.left - panelPadding) < 0.01 ||
          Math.abs(tile.left + tile.width - (v.width - panelPadding)) < 0.01);

      return { entry, part, handle: resizeHandle(tile, grid.pitch(), v, stretched) };
    }
  });
  const canChooseLooks = () => {
    const part = sizable()?.part;
    return !!part && !part[partData]?.invalid && partLooks(part.kind) !== undefined;
  };
  const lifted = createMemo(() => {
    const d = previewDrag();
    return d?.type === 'part' ? d : undefined;
  });
  const isCarried = (id: string) => !!lifted()?.parts.some((p) => p.id === id);
  const isPanelCarried = (id: string) => {
    const d = previewDrag();
    return d?.type === 'panel' && d.entry.panel.id === id;
  };
  const slots = createMemo(() => {
    const d = previewDrag();
    return d && !isPointOverDiscard(d.point, d) ? landing(d)?.slots : undefined;
  });
  const [flashKit, setFlashKit] = createSignal<string>();
  let clearFlash = () => {};
  let clearHold = () => {};
  const learned = settingsStore.read(editHintSeen);
  const hinted = createMemo<boolean>((prev) => learned || prev || selected().size > 0);

  if (!learned) {
    createEffect(hinted, (value) => {
      if (value) {
        settingsStore.write(editHintSeen, true);
      }
    });
  }

  const editBarSize = () => ({ width: measured.width || 520, height: measured.height || 56 });
  const [barAt, setBarAt] = createSignal(settingsStore.read(editBarPosition));
  const barDrag = createMemo(() => {
    const active = drag();
    return active?.type === 'bar' ? active : undefined;
  });
  const autoBarY = createMemo(() => {
    void workspace();
    const viewport = view();
    const size = untrack(editBarSize);
    const x = Math.max(8, (viewport.width - size.width) / 2);
    const occupied = untrack(visible)
      .filter((e) => !e.panel.owner)
      .flatMap((e) => e.frame.regions);
    let y = 10;

    while (y + size.height < viewport.height) {
      const obstacle = occupied.find((r) => overlap(r, { left: x, top: y, ...size }) > 0);

      if (!obstacle) {
        break;
      }

      y = obstacle.top + obstacle.height + 10;
    }

    return y + size.height < viewport.height ? y : 10;
  });
  const editBarPos = createMemo(() => {
    const size = editBarSize();
    const viewport = view();
    const d = barDrag();

    if (d) {
      return clampEditBar(
        { x: d.origin.x + d.point.x - d.start.x, y: d.origin.y + d.point.y - d.start.y },
        size,
        viewport
      );
    }

    const at = barAt();

    if (at) {
      return clampEditBar({ x: at.x * viewport.width, y: at.y * viewport.height }, size, viewport);
    }

    const x = Math.max(8, (viewport.width - size.width) / 2);

    return clampEditBar({ x, y: autoBarY() }, size, viewport);
  });
  const boardSafeArea = createMemo(() => safeArea(grid.pitch(), shown(), options.session.host.size(), partStretch));

  function isPointOverDiscard(point: Point, active = previewDrag()) {
    if (active?.type !== 'part' && !(active?.type === 'panel' && options.editing() && active.entry.panel.floating && !active.entry.panel.pen)) {
      return false;
    }

    const rect = discardZone()?.getBoundingClientRect();
    const v = view();
    return insideRect({ x: point.x + v.left, y: point.y + v.top }, rect);
  }

  function local(e: MouseEvent) {
    const v = view();

    return { x: e.clientX - v.left, y: e.clientY - v.top };
  }

  function begin(e: PointerEvent, gesture: Gesture) {
    if (drag() || e.button !== 0) {
      return;
    }
    e.preventDefault();
    setDrag(gesture);

    if (e.isTrusted && options.editing()) {
      surface()?.setPointerCapture(e.pointerId);
    }

    if (gesture.type === 'select') {
      clearHold = makeTimer(
        () => {
          if (drag()?.pointer === gesture.pointer && !drag()?.carried) {
            setDrag(undefined);
            setSpawn({ at: { x: e.clientX, y: e.clientY }, held: e.pointerId });
          }
        },
        420,
        setTimeout
      );
    }
  }

  function press(e: PointerEvent) {
    const base = start(e);
    const handle = sizable();

    if (handle && insideRect(base.point, handle.handle)) {
      begin(e, {
        ...base,
        entry: handle.entry,
        part: handle.part,
        dirX: handle.handle.dirX,
        dirY: handle.handle.dirY,
        type: 'resize'
      });
      return;
    }

    const target = hit(base.scene.entries, base.point);

    if (target?.part) {
      const pressed = target.part.id;
      const ids = selected().has(pressed) ? selected() : new Set([pressed]);
      const block = selectedBlock(base.scene, ids);
      begin(e, {
        ...base,
        ...block,
        type: 'part',
        pressed,
        grab: grabBlock(block, base.point, grid.pitch()),
        panels: []
      });
    } else if (target) {
      begin(e, { ...base, type: 'panel', entry: target.entry });
    } else {
      begin(e, { ...base, type: 'select' });
    }
  }

  function start(e: PointerEvent) {
    const point = local(e);

    return { point, start: point, pointer: e.pointerId, scene: scene(), carried: false };
  }

  function follow(e: PointerEvent) {
    const d = drag();

    if (!d || d.pointer !== e.pointerId) {
      return;
    }

    if (e.type === 'pointercancel' || e.type === 'lostpointercapture') {
      cancel();
      return;
    }

    if (e.type === 'pointermove' && e.pointerType === 'pen' && e.buttons === 0 && e.pressure === 0) {
      return;
    }

    const point = local(e);
    const carried = d.carried || Math.hypot(point.x - d.start.x, point.y - d.start.y) >= tapDistance;

    if (carried) {
      clearHold();
    }

    if (e.type === 'pointermove') {
      setDrag({ ...d, point, carried });
      return;
    }

    const highlighted = d.type === 'select' && d.carried ? selection() : undefined;
    const overDiscard = carried && d.type !== 'resize' && isPointOverDiscard(point, d);
    cancel();

    if (d.type === 'select') {
      // A stylus release may carry a stale hover coordinate. Commit the last highlighted set verbatim.
      setSelected(
        highlighted ?? (carried ? bandSelection(d.scene.entries, bandRect(d.start, point)) : new Set<string>())
      );

      if (!carried) {
        options.onOpenPanel(undefined);
      }

      return;
    }

    if (d.type === 'bar') {
      const pos = clampEditBar(
        { x: d.origin.x + point.x - d.start.x, y: d.origin.y + point.y - d.start.y },
        editBarSize(),
        view()
      );
      const at = viewFraction(pos, view(), { x: 0, y: 0 });
      setBarAt(at);
      settingsStore.write(editBarPosition, at);

      return;
    }

    if (!carried) {
      if (d.type === 'part' && d.pressed) {
        selectPart(d.pressed);
      } else if (d.type === 'part' && d.spawnAt) {
        drop({ ...d, point: { x: d.spawnAt.x - view().left, y: d.spawnAt.y - view().top } });
      }

      return;
    }

    // A round trip back to the original press must not migrate storage or reorder collisions.
    if ((d.type !== 'part' || !d.fromBox) && Math.hypot(point.x - d.start.x, point.y - d.start.y) < tapDistance) {
      return;
    }

    if (overDiscard) {
      if (d.type === 'panel' && d.entry.panel.floating && options.editing()) {
        const board = d.scene.board;
        options.board.set(pruneOwned({ ...board, panels: board.panels.filter((p) => p.id !== d.entry.panel.id) }));
        setSelected(new Set<string>());
      } else if (d.type === 'part' && !d.fromBox) {
        putAwayParts(new Set(d.parts.map((p) => p.id)));
      }

      return;
    }

    drop({ ...d, point });
  }

  function cancel() {
    clearHold();
    setDrag(undefined);
  }

  function drop(d: Gesture) {
    const result = landing(d);

    if (!result) {
      return false;
    }
    options.board.set(result.commit());

    if (d.type === 'part') {
      if (d.spawnAt) {
        setSpawn(undefined);
      } else if (d.fromBox && options.catalog() !== undefined) {
        options.onCloseCatalog();
      }

      if (!d.pressed || !selected().has(d.pressed)) {
        setSelected(new Set<string>());
      }
    }

    return true;
  }

  // Outside edit mode the original grip, tray or studio owns pointer capture.
  createEventListener(
    window,
    ['pointermove', 'pointerup', 'pointercancel'],
    (e) => {
      if (!options.editing()) {
        follow(e);
      }
    },
    { capture: true }
  );
  createEventListener(
    window,
    'keydown',
    (e) => {
      if (e.key === 'Escape' && drag()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancel();
      }
    },
    { capture: true }
  );
  // In live mode, pressing the open canvas (or anything outside the owned panel, its opening chain and any nested
  // popover marked `data-keeps-panel`) dismisses the owned panel and the pen menu without consuming the press so painting starts at once.
  createEventListener(
    window,
    'pointerdown',
    (e) => {
      const target = e.target instanceof Element ? e.target : undefined;
      const id = target?.closest<HTMLElement>('[data-part]')?.dataset.part;

      if (
        options.openPanel() &&
        !options.editing() &&
        !target?.closest('[data-owned], [data-keeps-panel]') &&
        !(id && chain().has(id))
      ) {
        options.onOpenPanel(undefined);
      }

      if (options.penMenu?.() && !options.editing() && !target?.closest('[data-pen-menu], [data-owned], [data-keeps-panel]')) {
        options.onClosePenMenu?.();
      }
    },
    { capture: true }
  );
  // The pen menu goes when the pen that was over it leaves it, as over the drawing it covers what is drawn next. A
  // pressed pen, as one that drags a slider past its end, and a list or popup opened from the menu keep it.
  let entered = false;
  createEffect(
    () => options.penMenu?.(),
    () => {
      entered = false;
    }
  );
  createEventListener(
    window,
    'pointermove',
    (e) => {
      if (options.editing() || !options.penMenu?.() || e.pointerType === 'touch' || e.buttons !== 0) {
        return;
      }

      const point = local(e);
      const away = Math.min(...laidOut().filter((entry) => entry.called).map(({ frame }) => distanceTo(point, frame.rect)));
      const over = e.target instanceof Element && e.target.closest('[data-keeps-panel], [data-pen-menu]');
      entered ||= away === 0;

      if (entered && !over && away > leaveDistance) {
        options.onClosePenMenu?.();
      }
    },
    { capture: true, passive: true }
  );
  createEffect(
    () => [workspace(), grid.pitch(), options.session.host.size().width, options.session.host.size().height].join('/'),
    cancel
  );
  onCleanup(() => {
    clearHold();
    clearFlash();
  });

  function togglePanel(id: string) {
    options.onOpenPanel(chain().has(id) ? findPart(shown(), id)?.panel.owner : id);
  }

  function selectPart(id: string) {
    const part = findPart(shown(), id)?.part;

    if (!options.editing() || !part) {
      return false;
    }
    setSelected(new Set([id]));

    if (partDefinition(part.kind)?.owned) {
      togglePanel(id);
    }

    return true;
  }

  function keyboard(e: KeyboardEvent) {
    const ids = visible().flatMap((e) => e.panel.parts.map((p) => p.id));

    if (!ids.length) {
      return;
    }

    const at = ids.indexOf([...selected()][0] ?? '');

    if (e.key === 'Enter' || e.key === ' ') {
      selectPart(ids[Math.max(0, at)]!);
    } else if (e.key.startsWith('Arrow')) {
      const direction = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      const id = ids[(Math.max(at, 0) + direction + ids.length) % ids.length]!;
      setSelected(new Set([at < 0 ? ids[0]! : id]));
    } else {
      return;
    }
    e.preventDefault();
  }

  function putAwayParts(ids: Set<string>) {
    const next = pruneOwned(without(scene(), ids));
    options.board.set(next);
    setSelected(new Set([...selected()].filter((id) => findPart(next, id))));
    const owner = options.openPanel();

    if (owner && !findPart(next, owner)) {
      options.onOpenPanel(undefined);
    }
  }

  function keepSelected() {
    if (!selected().size) {
      return;
    }

    const block = selectedBlock(scene(), selected());
    const board = options.board.latest();
    const floating = board.panels.find(
      (p) => p.floating && p.parts.length === selected().size && p.parts.every((t) => selected().has(t.id))
    )?.floating;
    const label = (kind: string) => kindLabel(kind, options.session.tools.library.presets());
    const name = nameKit(block.parts, { label, color: options.session.tools.current().color });
    const kit =
      options.kits.findSame(block.parts, floating) ??
      options.kits.save(
        board,
        { id: 'kept', at: { x: 0, y: 0 }, parts: block.parts, floating },
        options.kits.uniqueName(name)
      );
    clearFlash();
    setFlashKit(kit.id);
    clearFlash = makeTimer(() => setFlashKit(undefined), 1400, setTimeout);
  }

  function duplicateSelected() {
    if (!selected().size) {
      return;
    }

    const block = selectedBlock(scene(), selected());
    const copy = unpackKit(kitOf(shown(), { id: 'copy', at: block.origin, parts: block.parts }, ''));
    place({ ...copy, span: block.span, panelId: newId('panel'), grab: { x: 0, y: 0 } });
    setSelected(new Set(copy.parts.map((p) => p.id)));
  }

  function cargo(kind: string, span = partDefaultSpan(kind)): Cargo {
    const id = newId('part');
    const defaults = partDefinition(kind)?.owned;
    const panels = defaults?.parts.length
      ? [{ id: newId('panel'), at: { x: 0, y: 0 }, owner: id, parts: unpackKit({ ...defaults, owned: [] }).parts }]
      : [];

    return {
      parts: kind === 'floating' ? [] : [{ id, kind, span, cell: { column: 0, row: 0 } }],
      floating: kind === 'floating' ? true : undefined,
      panels,
      span,
      grab: { x: 0, y: 0 },
      panelId: newId('panel'),
      fromBox: true
    };
  }

  function lift(e: PointerEvent, c: Cargo, spawnAt?: Point) {
    const rect = (e.currentTarget as Element).getBoundingClientRect();
    const grab = computeGrabOffset(
      { x: e.clientX, y: e.clientY },
      rect,
      c.span,
      grid.cell(),
      grid.pitch(),
      !!spawnAt || c.parts.length !== 1
    );
    begin(e, { ...start(e), ...c, grab, spawnAt, type: 'part', fromBox: true });
  }

  function freeSpot(span: Span) {
    const { width, height } = grid.room(span);
    const occupied = laidOut().flatMap((e) => e.frame.regions);
    const v = view();

    for (let top = grid.pitch(); top + height < v.height; top += grid.pitch()) {
      for (let left = grid.pitch(); left + width < v.width; left += grid.pitch()) {
        if (occupied.every((r) => !overlap(r, { left, top, width, height }))) {
          return { x: left, y: top };
        }
      }
    }

    return { x: v.width / 2, y: v.height / 2 };
  }

  function place(c: Cargo) {
    const point = freeSpot(c.span);
    drop({ ...c, type: 'part', scene: scene(), pointer: 0, start: point, point, carried: true });
  }

  function openSpawn(point: Point) {
    if (!options.editing()) {
      return false;
    }
    cancel();
    setSpawn({ at: point });
    return true;
  }

  return {
    setLayer,
    setEditBar,
    setDiscardZone,
    selection,
    visible,
    sizable,
    chain,
    view,
    overlay,
    previewDrag,
    lifted,
    slots,
    band,
    editBarPos,
    editBarSize,
    spawn,
    flashKit,
    hinted,
    isCarried,
    isPanelCarried,
    isPointOverDiscard,
    canChooseLooks,
    togglePanel,
    selectPart,
    duplicateSelected,
    keepSelected,
    putAwaySelected: () => putAwayParts(new Set(selected())),
    onBoardKinds: createMemo(() => new Set(withoutPenMenu(shown()).panels.flatMap((p) => p.parts.map((t) => currentKind(t.kind))))),
    surfaceProps: {
      ref: setSurface,
      onPointerDown: press,
      onPointerMove: follow,
      onPointerUp: follow,
      onPointerCancel: follow,
      onLostPointerCapture: follow,
      onKeyDown: keyboard,
      onContextMenu: (e: MouseEvent) => {
        e.preventDefault();

        if (!spawn()) {
          openSpawn({ x: e.clientX, y: e.clientY });
        }
      }
    },
    dragEditBar: (e: PointerEvent) => begin(e, { ...start(e), type: 'bar', origin: editBarPos() }),
    startFloatingPanelDrag: (e: PointerEvent, entry: VisiblePanelEntry) =>
      begin(e, { ...start(e), type: 'panel', entry }),
    startNewPart: (e: PointerEvent, kind: string, at?: Point) => lift(e, cargo(kind), at),
    startKitDrag: (e: PointerEvent, kit: Kit, at?: Point) =>
      lift(e, { ...unpackKit(kit), span: partsBounds(kit.parts), grab: { x: 0, y: 0 }, panelId: newId('panel') }, at),
    liftExternalPart: (e: PointerEvent, kind: string, span: Span = { columns: 1, rows: 1 }) =>
      lift(e, cargo(kind, span)),
    placeExternalPart: (kind: string, span: Span = { columns: 1, rows: 1 }) => place(cargo(kind, span)),
    putAwayKind: (kind: string) =>
      putAwayParts(
        new Set(
          withoutPenMenu(options.board.latest())
            .panels.flatMap((p) => p.parts.filter((t) => currentKind(t.kind) === kind).map((t) => t.id))
        )
      ),
    closeSpawnMenu: () => setSpawn(undefined),
    ...(paintDebugEnabled
      ? {
          debug: {
            editing: options.editing,
            grid,
            layer,
            overlay,
            view,
            visible,
            shown,
            selection,
            sizable,
            boardSafeArea,
            isCarried,
            editBarSize,
            openSpawn,
            boardSelectionRect: () => {
              const boxes = visible().flatMap((e) =>
                [...e.frame.tiles].filter(([id]) => selection().has(id)).map(([, r]) => r)
              );
              return boxes.length ? boundsOf(boxes) : undefined;
            },
            isBusy: () => !!untrack(drag),
            setSelected,
            selectPart,
            putAwayParts,
            dispatch: drop,
            scene,
            cargo,
            freeSpot
          }
        }
      : {})
  };
}

/** How far from the pen menu, in CSS pixels, the pen has left it: past a slip over its edge. */
const leaveDistance = 40;

/** Whether the edit mode's hint was learned on this device. */
const editHintSeen = textSetting(
  settingsKeys.workspace.editHintSeen,
  false,
  (raw) => raw === '1',
  (seen) => (seen ? '1' : '0')
);

/**
 * Where the user last left the Edit bar, as fractions of the view. When the bar comes back, it shifts into the view
 * if it no longer fits. Absent until the bar is first moved.
 */
const editBarPosition = jsonSetting<Point | undefined>(settingsKeys.workspace.editBar, undefined, (stored) => {
  if (stored && typeof stored === 'object' && 'x' in stored && 'y' in stored) {
    const { x, y } = stored;

    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) {
      return { x, y };
    }
  }

  return undefined;
});
