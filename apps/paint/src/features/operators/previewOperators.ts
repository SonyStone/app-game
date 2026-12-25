import { z } from 'zod';
import type { createLocalUndo } from '../local-undo';
import type { createQuickShape } from '../quickshape';
import { maxWarpCells, warpCells, type createTransform } from '../transform';
import { settleEdit } from './operatorSettlement';
import { defineDocumentOperator, defineLocalOperator, type AnyOperator } from './defineOperator';

/** Dependencies of the preview commands, shared by editor and catalogue hosts. */
export type PreviewOperatorContext = {
  transform: Pick<ReturnType<typeof createTransform>,
    'active' | 'end' | 'stamp' | 'cancelAndWait' | 'reset' | 'setBox' | 'setSettings' | 'flip' | 'rotate' | 'distort' | 'warp' | 'warpGrid'
  >;
  localUndo: Pick<ReturnType<typeof createLocalUndo>, 'open' | 'apply' | 'cancelAndWait' | 'update' | 'setDepth'>;
  quickShape: Pick<ReturnType<typeof createQuickShape>, 'settings' | 'update'>;
  chooseLocalUndo: () => void;
  toggleTransform: ReturnType<typeof createTransform>['start'];
};

/** Defines the preview commands in registry order. */
export function createPreviewOperators(): readonly AnyOperator<PreviewOperatorContext>[] {
  const localOperator = defineLocalOperator<PreviewOperatorContext>();
  const documentOperator = defineDocumentOperator<PreviewOperatorContext>();

  return [
    // Transform
    localOperator({
      id: 'transform.editPreview',
      label: 'Edit transform preview',
      scope: 'view',
      modal: 'transform-contact',
      description: 'Moves the preview box or changes its settings, orientation, or warp.',
      params: transformPreviewParams,
      when: (s) => s.transform.active(),
      run: (s, params) => {
        switch (params.action) {
          case 'box': return s.transform.setBox(params.box);
          case 'settings': return s.transform.setSettings(params.patch);
          case 'flip': return s.transform.flip(params.axis);
          case 'rotate': return s.transform.rotate();
          case 'distort': return s.transform.distort(params.on);
          case 'warp': return s.transform.warp(params.on);
          case 'warp-grid': return s.transform.warpGrid(params.cells);
        }
      }
    }),
    localOperator({
      id: 'transform.reset',
      label: 'Reset transform preview',
      scope: 'view',
      when: (s) => s.transform.active(),
      run: (s) => s.transform.reset()
    }),
    documentOperator({
      id: 'transform.toggle',
      gremlin: { weight: 2, transform: 'open' },
      scope: 'document',
      modal: 'safe',
      label: 'Transform',
      category: 'transform',
      description: 'Starts transforming the selection or active layer, or applies the transform in progress.',
      run: (s, _params, requestId) => settleEdit(s.toggleTransform(requestId))
    }),
    documentOperator({
      id: 'transform.stamp',
      // It keeps the transform open, but like the closing commands runs only within one.
      gremlin: { weight: 2, transform: 'close', adds: 'layer' },
      scope: 'document',
      modal: 'transform-contact',
      label: 'Stamp a copy',
      category: 'transform',
      description:
        'Leaves the transformed pixels where they are and goes on transforming a copy, which lands on a new layer.',
      when: (s) => s.transform.active(),
      run: (s, _params, requestId) => settleEdit(s.transform.stamp(requestId))
    }),
    documentOperator({
      id: 'transform.confirm',
      gremlin: { weight: 4, transform: 'close' },
      scope: 'document',
      modal: 'transform-contact',
      label: 'Apply transform',
      category: 'transform',
      description: 'Applies the active transform.',
      when: (s) => s.transform.active(),
      run: (s, _params, requestId) => settleEdit(s.transform.end(requestId))
    }),
    documentOperator({
      id: 'transform.cancel',
      gremlin: { weight: 4, transform: 'close' },
      scope: 'document',
      modal: 'transform-contact',
      label: 'Cancel transform',
      category: 'transform',
      description: 'Cancels the active transform without modifying pixels.',
      when: (s) => s.transform.active(),
      run: (s, _params, requestId) =>
        settleEdit(s.transform.cancelAndWait(requestId), { status: 'rolled-back', reason: 'Transform canceled.', canceledModal: true })
    }),

    // Local undo
    localOperator({
      id: 'localUndo.setDepth',
      label: 'Set Local Undo depth',
      scope: 'view',
      params: z.object({ depth: z.number().int().positive() }),
      run: (s, { depth }) => s.localUndo.setDepth(depth)
    }),
    documentOperator({
      id: 'localUndo.configure',
      label: 'Configure Local Undo',
      scope: 'document',
      modal: 'safe',
      params: z.object({
        mode: z.enum(['brush', 'lasso', 'tap']), area: z.enum(['new', 'add', 'remove']),
        size: z.number(), hardness: z.number()
      }).partial(),
      run: (s, patch, requestId) => {
        const applied = s.localUndo.update(patch, requestId);
        return applied ? settleEdit(applied, { status: 'committed' }) : { status: 'committed' };
      }
    }),
    localOperator({
      id: 'localUndo.choose',
      label: 'Local undo',
      category: 'local-undo',
      description: 'Chooses the local undo tool and opens its settings window.',
      run: (s) => s.chooseLocalUndo()
    }),
    documentOperator({
      id: 'localUndo.apply',
      scope: 'document',
      modal: 'safe',
      label: 'Apply local undo',
      category: 'local-undo',
      description: 'Commits the open local undo preview as one undo step.',
      when: (s) => s.localUndo.open(),
      run: (s, _params, requestId) => settleEdit(s.localUndo.apply(requestId))
    }),
    documentOperator({
      id: 'localUndo.cancel',
      scope: 'document',
      modal: 'safe',
      label: 'Cancel local undo',
      category: 'local-undo',
      description: 'Discards the open local undo preview without modifying pixels.',
      when: (s) => s.localUndo.open(),
      run: (s, _params, requestId) =>
        settleEdit(s.localUndo.cancelAndWait(requestId), { status: 'rolled-back', reason: 'Local Undo canceled.', canceledModal: true })
    }),

    // QuickShape
    localOperator({
      id: 'quickShape.configure',
      label: 'Configure QuickShape',
      description: 'Enables QuickShape or changes how long a held stroke takes to snap.',
      params: z.object({ enabled: z.boolean(), delay: z.number() }).partial(),
      run: (s, patch) => s.quickShape.update(patch)
    }),
    localOperator({
      id: 'quickShape.toggle',
      label: 'QuickShape',
      category: 'quickshape',
      description: 'Toggles snapping held strokes into clean geometric shapes.',
      run: (s) => s.quickShape.update({ enabled: !s.quickShape.settings().enabled })
    })
  ];
}

const point = z.object({ x: z.number(), y: z.number() });
const transformPreviewParams = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('box'),
    box: z.object({
      offset: point, scale: point, angle: z.number(), pivot: point.optional(),
      corners: z.tuple([point, point, point, point]).optional(),
      warp: z.array(point).refine((points) => warpCells(points) !== undefined, 'Invalid warp grid.').optional()
    })
  }),
  z.object({
    action: z.literal('settings'),
    patch: z.object({
      proportional: z.boolean(), interpolation: z.enum(['smooth', 'pixels']), perspective: z.boolean()
    }).partial()
  }),
  z.object({ action: z.literal('flip'), axis: z.enum(['x', 'y']) }),
  z.object({ action: z.literal('rotate') }),
  z.object({ action: z.literal('distort'), on: z.boolean() }),
  z.object({ action: z.literal('warp'), on: z.boolean() }),
  z.object({ action: z.literal('warp-grid'), cells: z.number().int().min(1).max(maxWarpCells) })
]);
