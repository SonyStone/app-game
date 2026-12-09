import type { BlendMode, LayerAction } from '@app-game/paint-core/document';
import { editLayerTree, subtreeIds, type LayerPlace } from '@app-game/paint-core/layerTree';
import type { PaintCommand } from '@app-game/paint-core/protocol';
import { createMemo, createSignal } from 'solid-js';
import { createLayerProperties, layerBlendSchema } from '../../../features/properties';
import type { LegoServices } from '../LegoServices';
import {
  findNode,
  psdBlendModes,
  type LayerField,
  type LayerNode,
  type LayersModel,
  type PsdBlendMode,
  type ReorderZone
} from './layersModel';

/**
 * The drawing's own layers as a `LayersModel`, over `layers` (`LegoServices['layers']`). Every edit is one
 * `LayerAction` through `send`, so it lands in the document's undo history and the board's Undo takes it back; a
 * change that would leave the drawing as it is sends nothing, so it adds no empty undo step. The editable properties
 * are the registry's `layer[id].*` handles (`createLayerProperties`), which encode each edit and drop the empty ones.
 *
 * The engine keeps a tree of raster layers and folders. Raster layers have name, visibility, opacity, four blend
 * modes, alpha lock and clipping; folders have name, visibility, opacity and the same blend modes or Pass Through,
 * and can be the clipping base of the layers right above them, but cannot be clipped, locked or merged
 * (`groups.blendOnly`). So this model offers groups (enter a folder in the narrow strip, expand it in the wide tree,
 * add, group, ungroup, drag into and out of folders, drop a layer clipped onto a layer or folder), and multi-selection
 * for grouping and deleting several layers, each one engine action and one undo step. Raster layers and folders take
 * a mask each (`masks`): adding one, switching the paint target between a node's pixels and its mask, enabling,
 * linking, inverting, applying (rasters only) and deleting it are one engine action and one undo step each; Reveal and
 * Hide and the red overlay are view settings of the engine (`view`). It offers no adjustment layers, fill, Blend If,
 * colour tags, Reference, other locks, Paper or clearing, and no Solo: the engine has no action that shows one layer
 * alone, so hiding the others would take one undo step each.
 *
 * `send` is the part's guarded command (`frame.command(layers.action)`), so previews never edit. Thumbnails are read
 * only while `thumbnails()` holds (never in a catalog preview); the view that shows them asks for them through
 * `wantThumbnails`; folders have none. Which folders the narrow strip has entered, which ones the wide tree has
 * collapsed (new folders show open) and which layers are selected belong to the view: a part makes one per mounted
 * view.
 */
export function createDocumentLayers(options: {
  layers: Pick<LegoServices['layers'], 'state' | 'ready' | 'wantThumbnails' | 'thumbnail' | 'maskView'>;
  send: (action: LayerAction) => void;
  /** Sends how masks are painted, the red overlay or Reveal and Hide: the part's guarded mask operator dispatch. */
  view: (command: Extract<PaintCommand, { type: 'mask-overlay' | 'mask-paint' }>) => void;
  thumbnails: () => boolean;
  /** The session's keyed layer properties, when it owns them; the model binds its own over the layers' state without. */
  layerProperties?: Pick<ReturnType<typeof createLayerProperties>, 'layer'>;
}): LayersModel {
  const { layers: document, send, view } = options;
  const layerProperties = options.layerProperties ?? createLayerProperties({ state: document.state });
  /** The engine's layer tree in canonical order: every folder right after its children, siblings bottom first. */
  const engineNodes = () => document.state().nodes;
  const byId = createMemo(() => new Map(engineNodes().map((node) => [node.id, node])));
  const find = (id: string) => byId().get(id);
  const tree = createMemo(() => {
    const shown = options.thumbnails();
    return layerTree(engineNodes(), (id) => (shown ? document.thumbnail(id) : undefined));
  });

  const activeId = createMemo(() => document.state().activeId);

  const [entered, setEntered] = createSignal<readonly string[]>([]);
  /** The entered folders that still exist, each inside the one before; the first that is not ends the path. */
  const stack = createMemo(() => {
    const path: string[] = [];
    for (const id of entered()) {
      const node = find(id);
      if (node?.kind !== 'group' || node.parentId !== path.at(-1)) {
        break;
      }

      path.push(id);
    }

    return path;
  });
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set());
  const expandedIds = createMemo(() =>
    engineNodes()
      .filter((node) => node.kind === 'group' && !collapsed().has(node.id))
      .map((node) => node.id)
  );
  const [picked, setPicked] = createSignal<readonly string[]>([]);
  const selectedIds = createMemo(() => picked().filter((id) => byId().has(id)));

  /** Whether `id` and every folder it is in are visible, as merging needs. */
  const shows = (id: string): boolean => {
    const node = find(id);
    return !!node && node.visible && (node.parentId === undefined || shows(node.parentId));
  };
  /** Whether deleting `ids` and everything inside them leaves a raster layer, as the drawing must keep. */
  const leavesLayer = (ids: readonly string[]) => {
    const removed = new Set(ids.flatMap((id) => subtreeIds(engineNodes(), id)));
    return removed.size > 0 && engineNodes().some((node) => node.kind === 'raster' && !removed.has(node.id));
  };
  /** Leaves the entered folders from `id` on, which a command is about to take away or move. */
  const leaveEntered = (id: string) => {
    const at = stack().indexOf(id);
    if (at >= 0) {
      setEntered(stack().slice(0, at));
    }
  };
  /**
   * Where a new layer or folder goes: right above the active node in its folder, or at the top of the folder the
   * narrow strip has entered while that folder is the active node.
   */
  const newPlace = (): LayerPlace => {
    const active = find(activeId());
    const current = stack().at(-1);
    if (!active || active.id === current) {
      return { parentId: current ?? null, side: 'above' };
    }

    return { parentId: active.parentId ?? null, anchorId: active.id, side: 'above' };
  };
  /** Sends `relocate` to `place` when the engine would accept it and it moves the node. */
  const relocate = (id: string, place: LayerPlace) => {
    if (placed(engineNodes(), id, place) === 'moved') {
      send({ type: 'relocate', id, ...place });
    }
  };
  /** Whether the active node's mask is the paint target. */
  const paintsMask = () => document.state().activeTarget.type === 'mask';
  const select = (id: string) => {
    if ((id !== activeId() || paintsMask()) && find(id)) {
      send({ type: 'select', id });
    }
  };
  /** Sends a mask action for node `id` when it has a mask. */
  const withMask = (id: string, action: (mask: NonNullable<DocumentNode['mask']>) => LayerAction) => {
    const mask = find(id)?.mask;
    if (mask) {
      send(action(mask));
    }
  };

  return {
    capabilities: {
      // Pass Through is a folder's only (`groupOnly`), first for folders.
      blendModes: psdBlendModes.filter((mode) => isDocumentBlend(mode.id) || mode.id === 'pass-through'),
      locks: ['alpha'],
      clipping: true,
      dropZones: ['before', 'after', 'into', 'clip']
    },
    ready: document.ready,
    layers: tree,
    activeId,
    activeLayer: () => findNode(tree(), activeId()),
    totalCount: () => engineNodes().length,
    select,
    properties(id) {
      /** The handles bound now: edits keep them, since a command judges the owners' current state, not a memo. */
      const handles = layerProperties.layer(id);
      /**
       * The registry's handles for the layer as it is now. A read resolves them again, tracked, because the session's
       * handles are released while the layer is deleted and a new set serves it once an undo brings it back; a read
       * through `handles` would keep a released memo and its last value.
       */
      const live = () => layerProperties.layer(id);
      const commit = (command: { params: LayerAction } | undefined) => command && send(command.params);
      const field = <Value extends string | boolean>(
        handle: { command: (value: Value) => { params: LayerAction } | undefined },
        read: () => Value
      ): LayerField<Value> => ({ read, set: (value) => commit(handle.command(value)) });

      return {
        get name() {
          return field(handles.name, () => live().name.read());
        },
        get visible() {
          return field(handles.visible, () => live().visible.read());
        },
        get opacity() {
          const { opacity } = handles;
          return {
            read: () => Math.round(live().opacity.read() * 100),
            set(percent: number) {
              // The slider works in whole percents, so a value that rounds to what it shows is no change, however
              // fine the stored fraction is; the property itself keeps exact values.
              const whole = Math.max(0, Math.min(100, Math.round(percent)));
              const node = document.state().nodes.find((candidate) => candidate.id === id);
              if (node && whole !== Math.round(node.opacity * 100)) {
                commit(opacity.command(whole / 100));
              }
            }
          };
        },
        get blend() {
          const { blend } = handles;
          return {
            read: () => live().blend.read(),
            set: (mode: PsdBlendMode) => {
              const accepted = layerBlendSchema.safeParse(mode);
              if (accepted.success) {
                commit(blend.command(accepted.data));
              }
            }
          };
        },
        get alphaLock() {
          return field(handles.alphaLock, () => live().alphaLock.read());
        },
        get clipping() {
          return field(handles.clipping, () => live().clipping.read());
        }
      };
    },
    addLayer: () => send({ type: 'add', place: newPlace() }),
    duplicate: (id) => send({ type: 'duplicate', id }),
    canDelete: (id) => leavesLayer([id]),
    delete(id) {
      if (leavesLayer([id])) {
        leaveEntered(id);
        send({ type: 'delete', id });
      }
    },
    canMergeDown: (id) => canMergeDown(engineNodes(), id, shows),
    mergeDown(id) {
      if (canMergeDown(engineNodes(), id, shows)) {
        send({ type: 'merge-down', id });
      }
    },
    reorder(dragId, targetId, zone) {
      const dragged = find(dragId);
      const target = find(targetId);
      if (zone === 'clip') {
        // Right above the target and clipped to it, a layer or folder, in one step; a folder cannot be clipped.
        const place: LayerPlace = { parentId: target?.parentId ?? null, anchorId: targetId, side: 'above' };
        const moved =
          target && dragged?.kind === 'raster' && dragId !== targetId && placed(engineNodes(), dragId, place);
        if (moved && (moved === 'moved' || !dragged.clipping)) {
          send({ type: 'relocate', id: dragId, ...place, clipping: true });
        }

        return;
      }

      const place = dropPlace(target, zone);
      if (place && dragId !== targetId) {
        relocate(dragId, place);
      }
    },
    wantThumbnails: (cssSize) => document.wantThumbnails(cssSize),
    selection: {
      ids: selectedIds,
      toggle(id) {
        setPicked(selectedIds().includes(id) ? selectedIds().filter((other) => other !== id) : [...selectedIds(), id]);
      },
      clear: () => setPicked([]),
      delete(ids) {
        if (leavesLayer(ids)) {
          ids.forEach(leaveEntered);
          send({ type: 'delete', ids: [...ids] });
        }

        setPicked([]);
      }
    },
    masks: {
      target: () => (paintsMask() ? 'mask' : 'layer'),
      overlay: () => document.maskView().overlay,
      brush: () => document.maskView().paint,
      setTarget(id, target) {
        const node = find(id);
        const mask = target === 'mask';
        if (node && (!mask || node.mask) && (id !== activeId() || mask !== paintsMask())) {
          send({ type: 'select', id, target: mask ? 'mask' : 'pixels' });
        }
      },
      exit() {
        if (paintsMask()) {
          send({ type: 'select', id: activeId(), target: 'pixels' });
        }
      },
      add(id) {
        if (find(id) && !find(id)!.mask) {
          send({ type: 'add-mask', id });
        }
      },
      toggleEnabled: (id) => withMask(id, (mask) => ({ type: 'update-mask', id, patch: { enabled: !mask.enabled } })),
      invert: (id) => withMask(id, (mask) => ({ type: 'update-mask', id, patch: { inverted: !mask.inverted } })),
      toggleLinked: (id) => withMask(id, (mask) => ({ type: 'update-mask', id, patch: { linked: !mask.linked } })),
      remove: (id) => withMask(id, () => ({ type: 'delete-mask', id })),
      canApply: (id) => find(id)?.kind === 'raster' && !!find(id)!.mask,
      apply(id) {
        if (find(id)?.kind === 'raster') {
          withMask(id, () => ({ type: 'apply-mask', id }));
        }
      },
      toggleOverlay: () => view({ type: 'mask-overlay', enabled: !document.maskView().overlay }),
      setBrush(brush) {
        if (brush !== document.maskView().paint) {
          view({ type: 'mask-paint', paint: brush });
        }
      }
    },
    groups: {
      blendOnly: true,
      stack,
      expandedIds,
      add: () => send({ type: 'add-group', place: newPlace() }),
      enter(id) {
        const node = find(id);
        if (node?.kind !== 'group') {
          return;
        }

        const path: string[] = [];
        for (let folder: string | undefined = id; folder !== undefined; folder = find(folder)?.parentId) {
          path.unshift(folder);
        }

        setEntered(path);
        // The folder's top node becomes active, or the folder when it is empty.
        select(findNode(tree(), id)?.children?.[0]?.id ?? id);
      },
      exit() {
        const current = stack().at(-1);
        if (current !== undefined) {
          setEntered(stack().slice(0, -1));
          select(current);
        }
      },
      toggleExpand(id) {
        const next = new Set(collapsed());
        if (!next.delete(id)) {
          next.add(id);
        }

        setCollapsed(next);
      },
      group(ids) {
        if (ids.some((id) => byId().has(id))) {
          send({ type: 'group', ids: [...ids] });
        }

        setPicked([]);
      },
      ungroup(id) {
        if (find(id)?.kind === 'group') {
          leaveEntered(id);
          send({ type: 'ungroup', id });
        }
      },
      moveOut(id) {
        const parent = find(find(id)?.parentId ?? '');
        if (parent) {
          if (stack().at(-1) === parent.id) {
            setEntered(stack().slice(0, -1));
          }

          relocate(id, { parentId: parent.parentId ?? null, anchorId: parent.id, side: 'above' });
        }
      }
    }
  };
}

type DocumentNode = ReturnType<LegoServices['layers']['state']>['nodes'][number];
type DocumentLayer = Extract<DocumentNode, { kind: 'raster' }>;
type DocumentFolder = Extract<DocumentNode, { kind: 'group' }>;

/**
 * The engine's nodes, in canonical order, as the layers UI's tree: top first in every folder, a folder's children
 * under it. `thumb` gives a raster layer's thumbnail by its id and a mask's by the mask's id; folders have none of
 * their own.
 */
function layerTree(
  nodes: readonly DocumentNode[],
  thumb: (id: string) => string | undefined = () => undefined
): LayerNode[] {
  const siblings = new Map<string, DocumentNode[]>();
  for (const node of nodes) {
    const key = node.parentId ?? '';
    siblings.set(key, [...(siblings.get(key) ?? []), node]);
  }

  const build = (key: string): LayerNode[] =>
    (siblings.get(key) ?? [])
      .toReversed()
      .map((node) => (node.kind === 'group' ? folderNode(node, build(node.id), thumb) : layerNode(node, thumb)));
  return build('');
}

/**
 * Where a drop in `zone` of `target` puts the dragged node: right above (`before`) or below (`after`) it in its
 * folder, or at the top of it (`into`) when it is a folder. A clip drop moves and clips in one step of its own.
 */
function dropPlace(target: DocumentNode | undefined, zone: ReorderZone): LayerPlace | undefined {
  if (!target || zone === 'clip' || (zone === 'into' && target.kind !== 'group')) {
    return undefined;
  }

  if (zone === 'into') {
    return { parentId: target.id, side: 'above' };
  }

  return { parentId: target.parentId ?? null, anchorId: target.id, side: zone === 'before' ? 'above' : 'below' };
}

/**
 * What moving node `id` to `place` does in the engine: `moved` when it accepts the place (no folder into itself, an
 * anchor in the folder) and the tree changes, `same` when the node is there already, `undefined` when it refuses.
 */
function placed(nodes: readonly DocumentNode[], id: string, place: LayerPlace): 'moved' | 'same' | undefined {
  try {
    const draft = editLayerTree(nodes);
    draft.move(id, place);
    const moved = draft.result();
    return moved.some((node, index) => node.id !== nodes[index]!.id || node.parentId !== nodes[index]!.parentId)
      ? 'moved'
      : 'same';
  } catch {
    return undefined;
  }
}

/** An engine raster layer as the layers UI shows it. */
function layerNode(layer: DocumentLayer, thumb: (id: string) => string | undefined): LayerNode {
  return {
    id: layer.id,
    name: layer.name,
    type: 'raster',
    visible: layer.visible,
    blend: layer.blend,
    opacity: Math.round(layer.opacity * 100),
    clipping: !!layer.clipping,
    locks: { alpha: !!layer.alphaLock },
    thumb: thumb(layer.id),
    ...maskNode(layer, thumb)
  };
}

/** The mask of `node` as the layers UI shows it, with its thumbnail, `thumb` of its id; nothing without one. */
function maskNode(node: DocumentNode, thumb: (id: string) => string | undefined): Pick<LayerNode, 'mask'> {
  const mask = node.mask;
  return mask
    ? { mask: { thumb: thumb(mask.id), enabled: mask.enabled, linked: mask.linked, inverted: mask.inverted } }
    : {};
}

/** An engine folder as the layers UI shows it, with its blend mode, opacity and mask, without a thumbnail. */
function folderNode(
  folder: DocumentFolder,
  children: readonly LayerNode[],
  thumb: (id: string) => string | undefined
): LayerNode {
  return {
    id: folder.id,
    name: folder.name,
    type: 'group',
    visible: folder.visible,
    blend: folder.blend,
    opacity: Math.round(folder.opacity * 100),
    clipping: false,
    thumb: undefined,
    ...maskNode(folder, thumb),
    children
  };
}

/**
 * As the engine merges: a raster layer onto the raster layer right below it in the same folder, both shown with the
 * folders they are in.
 */
function canMergeDown(nodes: readonly DocumentNode[], id: string, shows: (id: string) => boolean) {
  const index = nodes.findIndex((node) => node.id === id);
  const node = nodes[index];
  const below = nodes[index - 1];
  // A raster layer ends no subtree, so the sibling right below it is the node right before it, if in its folder.
  return (
    node?.kind === 'raster' &&
    below?.kind === 'raster' &&
    below.parentId === node.parentId &&
    shows(node.id) &&
    shows(below.id)
  );
}

const documentBlendModes = { normal: true, multiply: true, screen: true, overlay: true } satisfies Record<
  BlendMode,
  true
>;

function isDocumentBlend(mode: PsdBlendMode): mode is BlendMode {
  return Object.hasOwn(documentBlendModes, mode);
}
