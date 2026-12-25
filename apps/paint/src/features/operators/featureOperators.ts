import { standardGremlinOperators } from '@app-game/paint-core/fuzz/standardOperators';
import { documentOperations, type OperationSettlement } from '@app-game/paint-core/operations/document';
import type { PaintCommand } from '@app-game/paint-core/protocol';
import { paintSymmetrySchema } from '@app-game/paint-core/symmetry';
import { z } from 'zod';
import type { createFrames } from '../frames';
import { propertyOperations, type PaintPropertyOwners } from '../properties';
import type { createSymmetry } from '../symmetry';
import { defineDocumentOperator, defineLocalOperator, type OperationHost, type AnyOperator } from './defineOperator';

/** Dependencies of the feature commands, shared by editor and catalogue hosts. */
export type FeatureOperatorContext = OperationHost & Pick<PaintPropertyOwners, 'camera' | 'symmetry' | 'canUpdateSymmetry'> & {
  symmetry: Pick<ReturnType<typeof createSymmetry>, 'toggle' | 'update'>;
  frames: Pick<ReturnType<typeof createFrames>, 'canUpdate' | 'add' | 'activate' | 'rename' | 'resize' | 'remove' | 'goTo'>;
};

/** Defines the feature commands in registry order. */
export function createFeatureOperators(): readonly AnyOperator<FeatureOperatorContext>[] {
  const localOperator = defineLocalOperator<FeatureOperatorContext>();
  const documentOperator = defineDocumentOperator<FeatureOperatorContext>();

  return [
    // Symmetry
    documentOperator({
      id: 'symmetry.toggle',
      scope: 'document',
      modal: 'safe',
      gremlin: standardGremlinOperators['symmetry.toggle'],
      label: 'Toggle symmetry',
      category: 'symmetry',
      description: 'Toggles paint symmetry on using the last enabled mode (or vertical) or off.',
      when: (s) => s.canUpdateSymmetry(),
      run: (s, _params, requestId) => runFeature(s, requestId, (send) => s.symmetry.toggle(s.camera.camera(), send))
    }),
    documentOperator({
      ...propertyOperations.symmetryMode,
      gremlin: standardGremlinOperators['symmetry.setMode'],
      when: (s) => s.canUpdateSymmetry(),
      run: (s, { mode }, requestId) => runFeature(s, requestId, (send) => s.symmetry.setMode(mode, s.camera.camera(), send))
    }),
    documentOperator({
      id: 'symmetry.configure',
      label: 'Configure symmetry',
      scope: 'document',
      modal: 'safe',
      params: paintSymmetrySchema,
      when: (s) => s.canUpdateSymmetry(),
      run: (s, settings, requestId) => runFeature(s, requestId, (send) => s.symmetry.update(settings, send))
    }),

    // Frames
    documentOperator({
      id: 'frame.edit',
      label: 'Edit frames',
      scope: 'document',
      modal: 'safe',
      params: z.discriminatedUnion('action', [
        z.object({ action: z.literal('add') }),
        z.object({ action: z.literal('activate'), id: z.string().optional() }),
        z.object({ action: z.literal('rename'), id: z.string(), name: z.string() }),
        z.object({
          action: z.literal('resize'),
          id: z.string(),
          rect: z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() })
        }),
        z.object({ action: z.literal('remove'), id: z.string() })
      ]),
      when: (s) => s.frames.canUpdate(),
      run: (s, params, requestId) => runFeature(s, requestId, (send) => {
        switch (params.action) {
          case 'add': return s.frames.add(undefined, send);
          case 'activate': return s.frames.activate(params.id, send);
          case 'rename': return s.frames.rename(params.id, params.name, send);
          case 'resize': return s.frames.resize(params.id, params.rect, send);
          case 'remove': return s.frames.remove(params.id, send);
        }
      })
    }),
    localOperator({
      id: 'frame.goTo',
      label: 'Fit frame in view',
      scope: 'view',
      params: z.object({ id: z.string() }),
      run: (s, { id }) => s.frames.goTo(id)
    })
  ];
}

function runFeature(
  session: FeatureOperatorContext, requestId: string,
  update: (send: (command: Extract<PaintCommand, { type: 'feature' }>) => Promise<OperationSettlement>) => void
) {
  let outcome: Promise<OperationSettlement> | undefined;
  update(({ feature, command }) => {
    outcome = session.operate({ id: documentOperations.feature.id, params: { feature, command } }, requestId);
    return outcome;
  });
  return outcome ?? { status: 'noop', reason: 'The feature settings did not change.' } as const;
}
