import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { createContext, onCleanup, untrack, useContext } from 'solid-js';
import type { Rect } from '../board';
import type { PartProperty } from '../parts/definition';

/** Structural category of a registered semantic UI node. */
export type SemanticNodeKind = 'board' | 'panel' | 'part' | 'overlay';

/** Real component handler exposed on a semantic node; callers supply the action's arguments. */
export type SemanticAction = (...args: never[]) => unknown;

/**
 * Live semantic descriptor registered by a real LEGO UI component while mounted.
 *
 * All value callbacks are evaluated lazily and untracked at query time, so registration creates no signals or effects
 * and never triggers `STRICT_READ_UNTRACKED` warnings.
 */
export type SemanticNode = {
  /** Unique node identifier within the studio's semantic tree (see `semantic*Id` helpers). */
  readonly id: string;
  readonly nodeKind: SemanticNodeKind;
  /** Parent semantic node id, omitted for top-level board and overlay nodes. */
  readonly parentId?: string;
  /** Primary ARIA role describing this node's interactive semantics; may be a getter reflecting live DOM role. */
  readonly role: string;
  /** Accessible name of the node as currently presented. */
  readonly name: () => string;
  /** Backing DOM element when mounted, or nullish while unattached. */
  readonly element: () => Element | null | undefined;
  /** Measured client bounds for controls whose backing element also covers the surrounding space. */
  readonly rect?: () => Rect | null;
  /** Geometric fallback rectangle in client CSS pixels for unlaid-out environments such as jsdom. */
  readonly fallbackRect?: () => Rect | null | undefined;
  /** Stacking tier matching CSS z-index and top-layer modal order (higher paints on top). */
  readonly zTier?: () => number;
  /** Node-kind-specific snapshot metadata (e.g. panel geometry, part flags, overlay props). */
  readonly meta: () => Record<string, unknown>;
  /** Bound Paint property address for parts that edit a property, or `undefined`. */
  readonly property?: () => PartProperty | undefined;
  /** Readiness predicate for async/modal overlays indicating DOM content is ready. */
  readonly ready?: () => boolean;
  /** Component operations available for the current part kind and interaction mode. */
  readonly actions: Readonly<Record<string, SemanticAction>>;
};

/**
 * Dev-only semantic UI tree context mounted by `LegoStudio` only when `paintDebugEnabled && debugHost` is true.
 * Omitted in production builds (never wrapped with `value={null}`) and remains `null` outside a debug host so
 * production bundles tree-shake the registry and context away.
 */
export const SemanticTreeContext = createContext<SemanticTree | null>(null);

/** Imperative query and registration surface returned by `createSemanticTree`. */
export type SemanticTree = ReturnType<typeof createSemanticTree>;

/**
 * Registers `node` in the enclosing `SemanticTreeContext` for the lifetime of the current Solid owner, removing it
 * automatically on `onCleanup`. Creates no signals or effects and is a no-op when debug is disabled or absent.
 */
export function registerSemanticNode(node: SemanticNode): void {
  if (!paintDebugEnabled) {
    return;
  }

  const tree = useContext(SemanticTreeContext);
  if (!tree) {
    return;
  }

  const unregister = tree.register(node);
  onCleanup(unregister);
}

/**
 * Creates a mutable, non-reactive registry of live `SemanticNode` instances with `WeakMap`-backed DOM element lookup.
 * Every node read callback and action runs inside `untrack(..., false)` so queries never subscribe or emit strict-read
 * warnings.
 */
export function createSemanticTree() {
  const nodes = new Map<string, SemanticNode>();
  const elementToNode = new WeakMap<Element, SemanticNode>();
  const lastElementByNode = new WeakMap<SemanticNode, Element>();

  function syncElements(): void {
    untrack(() => {
      for (const node of nodes.values()) {
        const current = node.element() ?? undefined;
        const previous = lastElementByNode.get(node);

        if (previous !== current) {
          if (previous && elementToNode.get(previous) === node) {
            elementToNode.delete(previous);
          }

          if (current) {
            elementToNode.set(current, node);
            lastElementByNode.set(node, current);
          } else {
            lastElementByNode.delete(node);
          }
        } else if (current && elementToNode.get(current) !== node) {
          elementToNode.set(current, node);
        }
      }
    }, false);
  }

  function register(raw: SemanticNode): () => void {
    const wrapped = wrapUntracked(raw);
    nodes.set(wrapped.id, wrapped);

    return () => {
      if (nodes.get(wrapped.id) === wrapped) {
        nodes.delete(wrapped.id);
      }

      const lastElement = lastElementByNode.get(wrapped);
      if (lastElement && elementToNode.get(lastElement) === wrapped) {
        elementToNode.delete(lastElement);
      }

      lastElementByNode.delete(wrapped);
    };
  }

  function list(nodeKind?: SemanticNodeKind): SemanticNode[] {
    if (nodeKind === undefined) {
      return [...nodes.values()];
    }

    const result: SemanticNode[] = [];
    for (const node of nodes.values()) {
      if (node.nodeKind === nodeKind) {
        result.push(node);
      }
    }

    return result;
  }

  function byId(id: string): SemanticNode | undefined {
    return nodes.get(id);
  }

  function byElement(element: Element | null | undefined): SemanticNode | undefined {
    if (!element) {
      return undefined;
    }

    const cached = elementToNode.get(element);
    if (cached && nodes.get(cached.id) === cached && cached.element() === element) {
      return cached;
    }

    syncElements();
    const resolved = elementToNode.get(element);
    if (resolved && nodes.get(resolved.id) === resolved) {
      return resolved;
    }

    return undefined;
  }

  function closest(element: Element | null | undefined): SemanticNode | undefined {
    if (!element) {
      return undefined;
    }

    syncElements();
    let current: Element | null = element;
    while (current) {
      const hit = elementToNode.get(current);
      if (hit && nodes.get(hit.id) === hit) {
        return hit;
      }

      current = current.parentElement;
    }

    return undefined;
  }

  function children(parentId: string | undefined): SemanticNode[] {
    const result: SemanticNode[] = [];
    for (const node of nodes.values()) {
      if (node.parentId === parentId) {
        result.push(node);
      }
    }

    return result;
  }

  return {
    /** Registers `node` and returns an idempotent disposer that removes only this registration. */
    register,
    /** Lists registered nodes in registration order, optionally filtered by `nodeKind`. */
    list,
    /** Looks up a registered node by its semantic `id`. */
    byId,
    /** Looks up the registered node whose `element()` is exactly `element` via a `WeakMap`. */
    byElement,
    /** Walks `element` and its ancestors to find the nearest registered semantic node. */
    closest,
    /** Returns all registered nodes whose `parentId` matches `parentId`. */
    children
  };
}

/** Semantic node id for the studio's tool board. */
export const semanticBoardId = 'board';

/** Formats a collision-free semantic node id for a board panel. */
export function semanticPanelId(panelId: string): string {
  return `panel:${panelId}`;
}

/** Formats a collision-free semantic node id for a board part. */
export function semanticPartId(partId: string): string {
  return `part:${partId}`;
}

/** Formats a collision-free semantic node id for a studio or board overlay. */
export function semanticOverlayId(name: string): string {
  return `overlay:${name}`;
}

/** Wraps a node's read callbacks and actions in `untrack(..., false)` so queries never track or warn. */
function wrapUntracked(node: SemanticNode): SemanticNode {
  return {
    id: node.id,
    nodeKind: node.nodeKind,
    ...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
    get role() {
      return untrack(() => node.role, false);
    },
    name: () => untrack(node.name, false),
    element: () => untrack(node.element, false),
    ...(node.rect ? { rect: () => untrack(node.rect!, false) } : {}),
    ...(node.fallbackRect ? { fallbackRect: () => untrack(node.fallbackRect!, false) } : {}),
    ...(node.zTier ? { zTier: () => untrack(node.zTier!, false) } : {}),
    meta: () => untrack(node.meta, false),
    ...(node.property ? { property: () => untrack(node.property!, false) } : {}),
    ...(node.ready ? { ready: () => untrack(node.ready!, false) } : {}),
    get actions() {
      return untrack(() => {
        const actions: Record<string, SemanticAction> = {};
        for (const [key, handler] of Object.entries(node.actions)) {
          actions[key] = (...args) => untrack(() => handler(...args), false);
        }
        return actions;
      }, false);
    }
  };
}
