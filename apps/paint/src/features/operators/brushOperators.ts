import { standardGremlinOperators } from '@app-game/paint-core/fuzz/standardOperators';
import type { OperationSettlement } from '@app-game/paint-core/operations/document';
import type { Result } from 'neverthrow';
import { z } from 'zod';
import { downloadBlob } from '../../shared/downloadBlob';
import type { PaintError } from '../../shared/errors';
import type { BrushEdit, createBrushTools, PaintTool } from '../brush';
import {
  brushAfter,
  loadBrushFileImport,
  loadPaintbrushFile,
  presetErases,
  presetGroups,
  recentBrushes,
  type createBrushLibrary,
  type createRecentPresets
} from '../brush-library';
import {
  brushSettingAvailable,
  brushSizeRejection,
  patchBrushSetting,
  propertyBrushSetting,
  propertyOperations,
  type PaintPropertyOwners
} from '../properties';
import { OperatorUnavailable, settleEdit } from './operatorSettlement';
import { defineDocumentOperator, defineLocalOperator, type AnyOperator, type EditorSettlement } from './defineOperator';

/** Dependencies of the brush commands, shared by editor and catalogue hosts. */
export type BrushOperatorContext = Pick<PaintPropertyOwners, 'brushSettings' | 'tools'> & {
  tool: () => PaintTool;
  tools: Pick<
    ReturnType<typeof createBrushTools>,
    'scaleSize' | 'preset' |
    'resetPreset' | 'savePreset' | 'savePresetAs' | 'deletePreset' | 'deletePresets' | 'abandonPreset' | 'setSharedSize'
  >;
  library: Pick<ReturnType<typeof createBrushLibrary>,
    'presets' | 'find' | 'update' | 'importPreset' | 'addImported' | 'assets' | 'resources'>;
  /** Studio baselines are owned by the live editor. The catalogue preview has no editor session to restore. */
  brushCheckpoints?: {
    capture: () => string;
    has: (id: string) => boolean;
    revert: (id: string) => boolean;
    saveAs: (id: string, name: string) => Promise<boolean>;
  };
  recentPresets: Pick<ReturnType<typeof createRecentPresets>, 'recent'>;
  chooseTool: (next: PaintTool) => void;
  choosePreset: (id: string, slot?: 'brush' | 'eraser') => PresetReply;
  usePreset: (id: string) => PresetReply;
};

/** Defines the brush commands in registry order. */
export function createBrushOperators(): readonly AnyOperator<BrushOperatorContext>[] {
  const localOperator = defineLocalOperator<BrushOperatorContext>();
  const documentOperator = defineDocumentOperator<BrushOperatorContext>();

  return [
    // Brush & Presets
    localOperator({
      id: 'brush.update',
      label: 'Adjust brush',
      description: 'Updates the supplied settings of the active brush.',
      params: brushSettingsPatch,
      run: (s, patch) => s.tools.updateBrush(patch)
    }),
    localOperator({
      ...propertyOperations.brushSize,
      gremlin: standardGremlinOperators['brush.setSize'],
      run: (s, { size }) => {
        const rejection = brushSizeRejection(size, s.tools.brush());
        if (rejection !== undefined) {
          return new OperatorUnavailable(rejection);
        }

        s.tools.updateBrush({ size });
      }
    }),
    documentOperator({
      ...propertyOperations.brushSetting,
      when: (s, params) => !params || brushSettingAvailable(propertyBrushSetting(params.id)!, s.brushSettings.latest()),
      run: async (s, { id, value }) => {
        const current = s.brushSettings.latest();
        const next = current && patchBrushSetting(propertyBrushSetting(id)!.setting, current, value);
        if (next === undefined || next === current?.text) {
          return { status: 'noop', reason: 'The setting is unchanged.' };
        }

        const edit = await s.brushSettings.edit(next);
        if (edit.status === 'failed') {
          throw new Error(edit.message);
        }

        return settleBrushEdit(edit);
      }
    }),
    documentOperator({
      id: 'brush.editSettingsDocument',
      label: 'Edit brush settings document',
      scope: 'session',
      modal: 'view',
      description: 'Applies the next brush settings document, with the same field ordering and publication as brush.setSetting.',
      params: z.object({ text: z.string() }),
      run: async (s, { text }) => settleBrushEdit(await s.brushSettings.edit(text))
    }),
    localOperator({
      id: 'brush.captureSettingsCheckpoint',
      label: 'Capture brush settings checkpoint',
      description: 'Returns a checkpoint ID for reverting or saving a copy within the current brush selection.',
      when: (s) => s.brushCheckpoints !== undefined,
      run: (s) => s.brushCheckpoints!.capture()
    }),
    localOperator({
      id: 'brush.revertSettings',
      label: 'Revert brush settings',
      description: 'Restores the brush settings at the checkpoint and discards pending edits to this selection.',
      params: z.object({ checkpoint: z.string().min(1) }),
      when: (s, params) => canUseBrushCheckpoint(s, params?.checkpoint),
      run: (s, { checkpoint }) => s.brushCheckpoints!.revert(checkpoint)
    }),
    localOperator({
      id: 'brush.saveSettingsAs',
      label: 'Save brush settings as a new preset',
      description: 'Waits for the edited brush, saves it as a new preset, and restores the source from the checkpoint.',
      params: z.object({ name: z.string().min(1), checkpoint: z.string().min(1) }),
      when: (s, params) => canUseBrushCheckpoint(s, params?.checkpoint),
      run: (s, { name, checkpoint }) => s.brushCheckpoints!.saveAs(checkpoint, name)
    }),
    localOperator({
      id: 'brush.scaleSize',
      gremlin: standardGremlinOperators['brush.scaleSize'],
      label: 'Scale brush size',
      category: 'brush',
      description: 'Multiplies the active brush size by `factor`.',
      params: z.object({ factor: z.number().positive() }),
      run: (s, { factor }) => s.tools.scaleSize(factor)
    }),
    localOperator({
      ...propertyOperations.brushOpacity,
      gremlin: standardGremlinOperators['brush.setOpacity'],
      run: (s, { opacity }) => s.tools.updateBrush({ opacity })
    }),
    documentOperator({
      id: 'brush.usePreset',
      label: 'Use brush preset',
      category: 'brush',
      scope: 'session',
      modal: 'view',
      description: 'Paints with preset `id`; keeps the eraser active unless the preset itself erases.',
      params: z.object({ id: z.string().min(1) }),
      run: (s, { id }) => settlePreset(s.usePreset(id))
    }),
    documentOperator({
      id: 'brush.step',
      label: 'Next or previous brush',
      category: 'brush',
      scope: 'session',
      modal: 'view',
      description: 'Paints with the brush `by` places after the one in use in its set, in library order, round its ends.',
      params: z.object({ by: z.int() }),
      run: (s, { by }) => settlePreset(s.usePreset(brushAfter(s.library.presets(), s.tools.preset(), by)))
    }),
    documentOperator({
      id: 'brush.back',
      label: 'Last brush',
      category: 'brush',
      scope: 'session',
      modal: 'view',
      description: 'Paints with the brush used before the one in use, or with `by` one from further back.',
      params: z.object({ by: z.int().min(1) }).optional(),
      run: (s, params) => {
        const id = recentBrushes(s.recentPresets, s.library)[(params?.by ?? 1) - 1];
        return id === undefined
          ? { status: 'noop' as const, reason: 'No other brush was used yet.' }
          : settlePreset(s.usePreset(id));
      }
    }),
    documentOperator({
      id: 'brush.selectPreset',
      label: 'Set brush slot preset',
      scope: 'session',
      modal: 'view',
      description: 'Selects a preset for a brush slot without switching tools.',
      params: z.object({ id: z.string().min(1), slot: z.enum(['brush', 'eraser']).optional() }),
      run: (s, { id, slot }) => settlePreset(s.choosePreset(id, slot))
    }),
    documentOperator({
      id: 'brush.choosePreset',
      label: 'Choose brush preset',
      category: 'brush',
      scope: 'session',
      modal: 'view',
      description: 'Selects preset `id` on the brush tool, or on the eraser tool when the preset erases.',
      params: z.object({ id: z.string().min(1) }),
      run: (s, { id }) => {
        const chosen = s.library.find(id);
        const slot = chosen && presetErases(chosen) ? 'eraser' : 'brush';
        if (s.tool() !== slot) {
          s.chooseTool(slot);
        }

        return settlePreset(s.choosePreset(id, slot));
      }
    }),
    localOperator({
      id: 'brush.managePreset',
      label: 'Manage brush presets',
      description: 'Resets, renames, saves, or deletes a preset, stops using a preset pending deletion, or sets shared brush sizing.',
      params: brushPresetParams,
      run: (s, params) => {
        switch (params.action) {
          case 'reset': return s.tools.resetPreset(params.id);
          case 'save': return s.tools.savePreset();
          case 'save-as': return s.tools.savePresetAs(params.name, params.groups);
          case 'rename': return renamePreset(s.library, params.id, params.name);
          case 'delete': return s.tools.deletePreset(params.id);
          case 'abandon': return s.tools.abandonPreset(params.id);
          case 'shared-size': return s.tools.setSharedSize(params.shared);
        }
      }
    }),
    localOperator({
      id: 'brush.deleteGroup',
      label: 'Delete brush group',
      category: 'brush',
      description: 'Deletes every user brush belonging to root group `group`.',
      params: z.object({ group: z.string().min(1) }),
      run: (s, { group }) => {
        const ids = s.library
          .presets()
          .filter((preset) => !preset.builtIn && preset.groupPath?.[0] === group)
          .map((preset) => preset.id);
        if (ids.length === 0) {
          return { status: 'noop' as const, reason: `No brushes found in group “${group}”.` };
        }

        s.tools.deletePresets(ids);
        return { deleted: ids.length };
      }
    }),
    localOperator({
      id: 'brush.importPreset',
      label: 'Import prepared brush preset',
      description: 'Stores a prepared preset and its decoded coverage. Importing the same source replaces it in place. Returns its ID.',
      params: preparedBrushParams,
      run: async (s, { preset, resources }) => (await s.library.importPreset(preset, resources)).id
    }),
    localOperator({
      id: 'brush.importFile',
      hostOnly: true,
      label: 'Import brush file',
      category: 'brush',
      description: 'Imports brushes from a `.paintbrush` or `.abr` file into the library.',
      params: z.object({ file: z.instanceof(File) }),
      run: async (s, { file }) => {
        const { importBrushFile } = await loadBrushFileImport();
        const result = await importBrushFile(file, s.library);
        const first = result.importedIds[0];
        if (first) {
          await s.usePreset(first);
        }

        if (result.imported === 0 && result.rejected.length) {
          throw new Error(result.rejected.join('\n'));
        }

        return result;
      }
    }),
    localOperator({
      id: 'brush.exportFile',
      label: 'Export brush file',
      category: 'brush',
      description: 'Exports the specified brush preset as a `.paintbrush` download.',
      params: z.object({ id: z.string().min(1) }),
      run: async (s, { id }) => {
        const selected = s.library.find(id);
        if (!selected) {
          throw new Error('Brush no longer exists');
        }

        const images = await (selected.abrDocument ? s.library.assets(selected) : s.library.resources(selected));
        if (images.isErr()) {
          throw new Error(images.error.message);
        }

        const { exportPaintbrush } = await loadPaintbrushFile();
        const bytes = await exportPaintbrush(selected, images.value);
        downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), `${selected.name}.paintbrush`);
      }
    })
  ];
}

type PresetReply = Promise<Result<void, PaintError> | undefined>;

async function settlePreset(reply: PresetReply): Promise<OperationSettlement> {
  const result = await reply;
  if (!result) {
    return { status: 'refused', code: 'missing-target', reason: 'The brush preset no longer exists.' };
  }

  if (result.isErr() && result.error.kind === 'aborted') {
    return { status: 'noop', reason: 'Another brush choice superseded this one.' };
  }

  return settleEdit(result);
}


function settleBrushEdit(edit: BrushEdit): EditorSettlement {
  switch (edit.status) {
    case 'published': return { status: 'committed', value: edit.status };
    case 'superseded': return { status: 'noop', reason: 'A later brush edit superseded this setting.', value: edit.status };
    case 'failed': return { status: 'refused', code: 'failed', reason: edit.message, value: edit.status };
  }
}

function canUseBrushCheckpoint(session: BrushOperatorContext, id: string | undefined) {
  if (!session.brushCheckpoints) {
    return false;
  }

  return id === undefined || session.brushCheckpoints.has(id) ||
    new OperatorUnavailable('This checkpoint no longer belongs to the current brush selection.', 'missing-target');
}

function renamePreset(library: Pick<BrushOperatorContext['library'], 'find' | 'update'>, id: string, name: string) {
  const preset = library.find(id);
  if (!preset) {
    return new OperatorUnavailable('The brush preset no longer exists.', 'missing-target');
  }

  if (preset.builtIn) {
    return new OperatorUnavailable('Built-in brush presets cannot be renamed.');
  }

  if (preset.name === name) {
    return false;
  }

  library.update(id, { name });
}

const presetGroup = z.enum(Object.keys(presetGroups) as (keyof typeof presetGroups)[]);
const brushPresetActions = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['reset', 'delete', 'abandon']), id: z.string().min(1) }),
  z.object({ action: z.literal('save') }),
  z.object({
    action: z.literal('save-as'),
    name: z.string().min(1),
    groups: z.array(presetGroup).optional()
  }),
  z.object({ action: z.literal('rename'), id: z.string().min(1), name: z.string().trim().min(1) }),
  z.object({ action: z.literal('shared-size'), shared: z.boolean() })
]);

// Keep an object at the root for MCP discovery and validate each action's required fields at dispatch.
const brushPresetParams = z.object({
  action: z.enum(['reset', 'delete', 'abandon', 'save', 'save-as', 'rename', 'shared-size']),
  id: z.string().optional(), name: z.string().optional(), groups: z.array(presetGroup).optional(),
  shared: z.boolean().optional()
}).pipe(brushPresetActions);

const brushSettingsPatch = z.object({
  color: z.string(), backgroundColor: z.string(), size: z.number(), hardness: z.number(),
  flow: z.number(), opacity: z.number(), spacing: z.number(), pressureSize: z.boolean(),
  pressureFlow: z.boolean(), mixing: z.enum(['linear', 'classic']), tool: z.enum(['brush', 'eraser']),
  engine: z.object({ id: z.string().min(1), settings: z.unknown() }),
  stroke: z.object({
    mode: z.enum(['none', 'studio', 'normal', 'smooth', 'stabilizer']),
    normal: z.number(), smooth: z.number(), stabilizer: z.number(), catchUp: z.boolean()
  })
}).partial();

const brushDimension = z.number().int().min(1).max(16384);
const brushCoverage = z.object({
  id: z.string().min(1).max(512).refine((id) => id.trim().length > 0),
  width: brushDimension, height: brushDimension, format: z.literal('r8unorm'),
  pixels: z.union([z.array(z.number().int().min(0).max(255)), z.instanceof(Uint8Array)])
}).refine(({ pixels, width, height }) => pixels.length === width * height, {
  path: ['pixels'], message: 'Provide exactly width × height coverage bytes.'
}).transform(({ pixels, ...resource }) => ({ ...resource, pixels: new Uint8Array(pixels) }));

const preparedBrushParams = z.object({
  preset: z.object({
    name: z.string().min(1), source: z.string().min(1), settings: brushSettingsPatch,
    abrDocument: z.string().optional(), nativeDocument: z.string().optional(),
    resourceIds: z.array(z.string()).optional(), assetIds: z.array(z.string()).optional(),
    derivedFrom: z.string().optional()
  }),
  resources: z.array(brushCoverage)
});
