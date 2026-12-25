import { standardGremlinOperators } from '@app-game/paint-core/fuzz/standardOperators';
import { z } from 'zod';
import type { createBrushTools, createMixerBrush } from '../brush';
import type { createCanvasColorPicker, createRecentColors } from '../color';
import { propertyOperations, type PaintPropertyOwners } from '../properties';
import { settleEdit } from './operatorSettlement';
import { defineDocumentOperator, defineLocalOperator, type AnyOperator } from './defineOperator';

/** Dependencies of the color commands, shared by editor and catalogue hosts. */
export type ColorOperatorContext = {
  mixer: Pick<ReturnType<typeof createMixerBrush>, 'cancelPick' | 'command' | 'pick' | 'available'>;
  colorPicker: Pick<ReturnType<typeof createCanvasColorPicker>, 'cancel' | 'arm'> & {
    settings: Pick<ReturnType<typeof createCanvasColorPicker>['settings'], 'update'>;
  };
  recentColors: Pick<ReturnType<typeof createRecentColors>, 'remember' | 'last'>;
  loadColor: (color: string) => void;
  setColor: (color: string) => void;
  setClear: (on?: boolean) => void;
  tools: Pick<ReturnType<typeof createBrushTools>, 'brush' | 'swapColors' | 'resetColors' | 'canClear'> &
    Pick<PaintPropertyOwners['tools'], 'updateBrush'>;
};

/** Defines the color commands in registry order. */
export function createColorOperators(): readonly AnyOperator<ColorOperatorContext>[] {
  const localOperator = defineLocalOperator<ColorOperatorContext>();
  const documentOperator = defineDocumentOperator<ColorOperatorContext>();

  return [
    // Color
    localOperator({
      id: 'color.configurePicker',
      label: 'Configure color picker',
      description: 'Sets the sample size and whether the picker samples the view or the active layer.',
      params: z.object({ source: z.enum(['view', 'layer']), size: z.literal([1, 3, 5]) }).partial(),
      run: (s, patch) => s.colorPicker.settings.update(patch)
    }),
    localOperator({
      id: 'color.armPicker',
      label: 'Pick color from canvas',
      run: (s) => { s.colorPicker.arm(); }
    }),
    localOperator({
      id: 'color.cancelPicker',
      label: 'Cancel color pick',
      run: (s) => s.colorPicker.cancel()
    }),
    localOperator({
      id: 'mixer.cancelPick',
      label: 'Cancel Mixer Brush pick',
      run: (s) => s.mixer.cancelPick()
    }),
    localOperator({
      id: 'mixer.pick',
      label: 'Pick paint for Mixer Brush',
      when: (s) => s.mixer.available(),
      run: (s) => s.mixer.pick()
    }),
    documentOperator({
      id: 'mixer.command',
      label: 'Change Mixer Brush reservoir',
      scope: 'session',
      modal: 'view',
      params: z.object({ action: z.enum(['load', 'clean']) }),
      when: (s) => s.mixer.available(),
      run: (s, { action }, requestId) => settleEdit(s.mixer.command(action, requestId))
    }),
    localOperator({
      ...propertyOperations.color,
      gremlin: standardGremlinOperators['color.set'],
      run: (s, { color }) => s.setColor(color)
    }),
    localOperator({
      id: 'color.restore',
      label: 'Restore color',
      category: 'color',
      description: 'Restores a cancelled foreground color edit without changing the active tool.',
      params: z.object({ color: z.string().min(1) }),
      run: (s, { color }) => s.tools.updateBrush({ color })
    }),
    localOperator({
      id: 'color.load',
      label: 'Load brush color',
      category: 'color',
      description: 'Loads a color into the brush (and Mixer Brush reservoir when active).',
      params: z.object({ color: z.string().min(1) }),
      run: (s, { color }) => s.loadColor(color)
    }),
    localOperator({
      id: 'color.setClear',
      label: 'Clear color',
      category: 'color',
      description: 'Paints with the clear color, erasing with the brush in use, or with its color again. Toggles by default.',
      params: z.object({ on: z.boolean().optional() }).optional(),
      when: (s) => s.tools.canClear(),
      run: (s, params) => s.setClear(params?.on)
    }),
    localOperator({
      id: 'color.swap',
      gremlin: standardGremlinOperators['color.swap'],
      label: 'Swap colors',
      category: 'color',
      description: 'Swaps foreground and background colors.',
      run: (s) => s.tools.swapColors()
    }),
    localOperator({
      id: 'color.back',
      label: 'Last color',
      category: 'color',
      description: 'Paints with the color used before the one in use, or with `by` one from further back.',
      params: z.object({ by: z.int().min(1) }).optional(),
      run: (s, params) => {
        const by = params?.by ?? 1;
        const color = s.recentColors.last(s.tools.brush().color, by)[by - 1];
        return color === undefined ? { status: 'noop', reason: 'No other color was used yet.' } : s.setColor(color);
      }
    }),
    localOperator({
      id: 'color.reset',
      gremlin: standardGremlinOperators['color.reset'],
      label: 'Reset colors',
      category: 'color',
      description: 'Resets foreground and background colors to default.',
      run: (s) => s.tools.resetColors()
    }),
    localOperator({
      id: 'color.remember',
      label: 'Remember recent color',
      category: 'color',
      description: 'Records a settled color in the session’s recent-color history.',
      params: z.object({ color: z.string().min(1) }),
      run: (s, { color }) => s.recentColors.remember(color)
    })
  ];
}
