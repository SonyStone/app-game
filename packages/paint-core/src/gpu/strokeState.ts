import type { BrushSolverStroke, BrushMark } from './brushSolver';
import type { Result } from '../asyncResult';
import type { Layer, TileChange } from '../document';
import { coverageFromRgba, coverageTile } from '../layerMask';
import { tileHasAlpha, unpackTile, type TileData } from '../tilePixels';
import type { createDisplayCache } from './displayCache';
import { isMaskPlane } from './maskPlane';
import type { TargetViews } from './targetView';
import type { TileResidency } from './tileResidency';

/**
 * Mutable state of the renderer's current stroke, shared by residency (eviction snapshots), rasterization and
 * frame composition. The prepared solver lives until commit or cancellation.
 */
export type StrokeData = {
  /** The stroke being painted, until finish/cancel/reset. */
  current: { layer: Layer; solver: BrushSolverStroke } | undefined;
  /** Snapshot per touched tile id: the committed version before the stroke and any evicted output. */
  tiles: Map<string, StrokeTileSnapshot>;
  /** Display-only preview stamps per tile key; never committed. */
  tail: Map<string, BrushMark[]>;
};

/** Committed tile before the stroke plus the evicted stroke output and coverage needed to resume painting it. */
export type StrokeTileSnapshot = {
  before: TileData | undefined;
  /** Solver-owned coverage channels, in the same order as its GPU readback sources. */
  coverage?: readonly Uint8Array[];
  output?: Uint8Array;
  /** Pending eviction readback; failed results stay attached until finish or a revisit observes them. */
  pending?: Promise<Result<void>>;
};

export function createStrokeData(): StrokeData {
  return {
    current: undefined,
    tiles: new Map(),
    tail: new Map()
  };
}

/**
 * Stroke lifecycle over the shared StrokeData: begin captures the brush and target layer, preview replaces the
 * disposable tail, finish reads touched tiles back into atomic tile changes, and cancel/reset discard them.
 * Every call must be serialized with painting and rendering.
 */
export function createStrokeState(
  data: StrokeData,
  deps: {
    residency: TileResidency;
    targets: TargetViews;
    displayCache: ReturnType<typeof createDisplayCache>;
    /** Invalidates virtual-texture coverage after committed pixels change. */
    invalidateOverview: () => void;
    /** Whether commits can change the virtual-texture representation of other targets. */
    streaming: boolean;
    allowsTile: (key: string) => boolean;
    sharedScratch?: boolean;
  }
) {
  const { residency, targets } = deps;

  return {
    /** Captures the target and brush until the stroke finishes or is cancelled. */
    begin(layer: Layer, prepare: () => BrushSolverStroke) {
      if (data.current) {
        throw new Error('Finish the current stroke before beginning another.');
      }

      const solver = prepare();
      residency.configure(!!solver.transient && deps.sharedScratch !== false);
      setTail([]);
      for (const target of targets.all()) {
        // Without a complete view to reproject, a streaming target must rebuild before the stroke shows.
        if (deps.streaming && !target.complete) {
          target.damage.invalidate();
        }

        target.dropFallback();
      }

      solver.start?.();
      data.current = { layer, solver };
    },

    /** Replaces display-only stamps; these never enter readback, history or saved tiles. */
    preview(dabs: readonly BrushMark[]) {
      setTail(data.current ? dabs : []);
    },

    /**
     * Commits touched pixels in bounded readback chunks; retains reusable GPU resources for subsequent strokes. A
     * stroke on a mask's plane (`maskPlane`) commits stored coverage (`coverageFromRgba`), no tile where it is all
     * `outside`.
     */
    async finish(): Promise<TileChange[]> {
      const stroke = data.current;
      if (!stroke) {
        return [];
      }

      setTail([]);
      await stroke.solver.flush?.(true);
      await residency.awaitSnapshots([...data.tiles.values()].map((snapshot) => snapshot.pending));

      const outputs = await residency.readBack([...data.tiles.keys()].filter((id) => residency.has(id)));
      const changes: TileChange[] = [];
      const plane = isMaskPlane(stroke.layer) ? stroke.layer.maskOf : undefined;
      for (const [id, snapshot] of data.tiles) {
        const read = outputs.get(id);
        const after = read?.pixels ?? snapshot.output;
        const key = id.slice(stroke.layer.id.length + 1);
        if (!after) {
          continue;
        }

        // A mask's plane goes back to one channel of stored coverage, without the tiles that are all `outside`.
        if (plane) {
          const coverage = coverageFromRgba(unpackTile(after), plane.inverted);
          changes.push({
            layerId: stroke.layer.id,
            key,
            before: snapshot.before,
            after: coverageTile(coverage, plane.outside)
          });
          continue;
        }

        changes.push({
          layerId: stroke.layer.id,
          key,
          before: snapshot.before,
          after: (read ? read.alpha : tileHasAlpha(after)) ? after : undefined
        });
      }

      data.tiles.clear();
      end(true);
      deps.invalidateOverview();
      for (const target of targets.all()) {
        target.holdPreview();
        // VT can change representation at commit. Every target retains its preview until ready too.
        if (deps.streaming) {
          target.damage.invalidate();
        }
      }

      for (const change of changes) {
        targets.mark(change.key);
      }

      return changes;
    },

    /** Discards preview pixels and restores the committed document on the next render. */
    cancel() {
      setTail([]);
      for (const target of targets.all()) {
        if (data.tiles.size) {
          target.dropFallback();
        } else {
          target.hold = '';
        }
      }

      const layerId = data.current?.layer.id ?? '';
      for (const id of data.tiles.keys()) {
        targets.mark(id.slice(layerId.length + 1));
        deps.displayCache.remove(id);
        residency.discard(id);
      }

      data.tiles.clear();
      residency.cancelReadbacks();
      end(false);
    },

    /** Invalidates cached pixels after undo, redo or import. */
    reset() {
      setTail([]);
      for (const target of targets.all()) {
        target.dropFallback();
      }

      deps.invalidateOverview();
      deps.displayCache.clear();
      targets.invalidate();
      residency.clear();
      data.tiles.clear();
      end(false);
    },

    /** Occupied tile keys of the active stroke on `layer`, for the debug wireframe. */
    activeKeys(layer: Layer) {
      if (data.current?.layer.id !== layer.id) {
        return [];
      }

      return [...data.tiles.keys()].map((id) => id.slice(layer.id.length + 1));
    }
  };

  /** Releases gesture resources and tells the solver whether to retain tool paint for the next stroke. */
  function end(committed: boolean) {
    const current = data.current;
    data.current = undefined;
    current?.solver.release?.(committed);
  }

  /** Replaces the disposable tail, damaging both the old and the new tail tiles on every target. */
  function setTail(dabs: readonly BrushMark[]) {
    data.current?.solver.validate?.(dabs);
    for (const key of data.tail.keys()) {
      targets.mark(key);
    }

    data.tail.clear();
    for (const dab of dabs) {
      for (const key of data.current!.solver.tiles(dab)) {
        if (!deps.allowsTile(key)) {
          continue;
        }

        const list = data.tail.get(key) ?? [];
        list.push(dab);
        data.tail.set(key, list);
        targets.mark(key);
      }
    }
  }
}
