import { z } from 'zod';
import { defineOperator, describeOperator, type AnyOperator } from '../../features/operators';
import type { LegoAccent, LegoCorners } from './options';
import type { CatalogTarget } from './PartsTray';
import type { WorkspaceControls, WorkspaceId } from './workspaces';

/** Workspace identifier schema matching `WorkspaceId`: one of `workspaceList` or a workspace the user saved. */
export const workspaceIdSchema = z.union([
  z.enum(['photoshop', 'procreate', 'custom']),
  z.templateLiteral(['saved-', z.string().min(1)])
]);

/** Catalog section schema matching `CatalogTarget`. */
export const catalogTargetSchema = z.enum(['interface', 'parts']);

/** Accent identifier schema matching `accentOptions`. */
export const legoAccentSchema = z.enum(['neutral', 'blue', 'teal', 'orange', 'violet']);

/** Corner style schema matching `cornerOptions`. */
export const legoCornersSchema = z.enum(['squircle', 'round']);

/** Host callbacks supplied by `LegoStudio` (or a test/catalogue host) for LEGO-only operators. */
export type LegoHostActions = {
  openBrushSettings: () => void;
  openPen: (measure: boolean) => void;
  openAbr?: () => void;
  openOptions: () => void;
  openCatalog: (target: CatalogTarget) => void;
  editLayout: () => void;
  exitEdit: () => void;
  toggleZen?: () => void;
  togglePenMenu?: () => void;
  setCell: (cell: number) => void;
  setLuminance?: (luminance: number) => void;
  setAccent?: (accent: LegoAccent) => void;
  setCorners?: (corners: LegoCorners) => void;
  workspaces?: Pick<WorkspaceControls, 'switchTo'>;
};

/**
 * Builds the LEGO host-scoped operators registered under `LegoStudio`'s Solid owner (and removed on disposal).
 * Keeping them in the session's shared operator registry lets `listOperators()` and `dispatch()` discover and run
 * studio UI commands alongside session operators.
 */
export function createLegoOperators<Context = unknown>(actions: LegoHostActions): readonly AnyOperator<Context>[] {
  return defineLegoOperators(() => actions);
}

/** Describes the shared host definitions without a studio or access to its callbacks. */
export function describeLegoOperators() {
  return defineLegoOperators(() => {
    throw new Error('A LEGO host is required to run an operator or evaluate its availability.');
  }).map(describeOperator);
}

function defineLegoOperators<Context>(actions: () => LegoHostActions): readonly AnyOperator<Context>[] {
  return [
    defineOperator<Context>({
      id: 'studio.openBrushEditor',
      label: 'Brush settings',
      category: 'studio',
      description: 'Shows the settings of the brush in use beside the drawing, or puts them away.',
      run: () => actions().openBrushSettings()
    }),
    defineOperator<Context>({
      id: 'studio.openOptions',
      label: 'Menu',
      category: 'studio',
      description: 'Opens the Menu dialog on the Interface section.',
      run: () => actions().openOptions()
    }),
    defineOperator<Context, z.ZodOptional<z.ZodObject<{ target: z.ZodOptional<typeof catalogTargetSchema> }>>>({
      id: 'studio.openCatalog',
      label: 'Menu section',
      category: 'studio',
      description: 'Opens the Menu dialog on the requested section (defaults to parts).',
      params: z.object({ target: catalogTargetSchema.optional() }).optional(),
      run: (_ctx, params) => actions().openCatalog(params?.target ?? 'parts')
    }),
    defineOperator<Context>({
      id: 'studio.editLayout',
      label: 'Edit layout',
      category: 'studio',
      description: 'Enters LEGO board layout edit mode.',
      run: () => actions().editLayout()
    }),
    defineOperator<Context>({
      id: 'studio.exitEdit',
      label: 'Done editing layout',
      category: 'studio',
      description: 'Exits LEGO board layout edit mode.',
      run: () => actions().exitEdit()
    }),
    defineOperator<Context>({
      id: 'studio.toggleZen',
      scope: 'view',
      label: 'Zen mode',
      category: 'studio',
      description: 'Hides the board and leaves the drawing with the pen menu, or shows the board again.',
      when: () => actions().toggleZen !== undefined,
      run: () => actions().toggleZen?.()
    }),
    defineOperator<Context>({
      id: 'studio.togglePenMenu',
      scope: 'view',
      label: 'Pen menu',
      category: 'studio',
      description: 'Calls the pen menu to where the pen last was over the drawing, or puts it away.',
      when: () => actions().togglePenMenu !== undefined,
      run: () => actions().togglePenMenu?.()
    }),
    defineOperator<Context, z.ZodOptional<z.ZodObject<{ measure: z.ZodOptional<z.ZodBoolean> }>>>({
      id: 'studio.openPen',
      label: 'Pressure calibration',
      category: 'studio',
      description: 'Shows the pen pressure curve beside the drawing, optionally starting pressure measurement.',
      params: z.object({ measure: z.boolean().optional() }).optional(),
      run: (_ctx, params) => actions().openPen(params?.measure ?? false)
    }),
    defineOperator<Context>({
      id: 'studio.openAbrViewer',
      label: 'Open ABR brush viewer',
      category: 'studio',
      description: 'Opens the Photoshop `.abr` brush file viewer when supported by the host.',
      when: () => actions().openAbr !== undefined,
      run: () => actions().openAbr?.()
    }),
    defineOperator<Context, z.ZodObject<{ cell: z.ZodNumber }>>({
      id: 'studio.setGridCell',
      scope: 'view',
      label: 'Set grid size',
      category: 'studio',
      description: 'Sets the LEGO grid cell size in CSS pixels.',
      params: z.object({ cell: z.number().positive() }),
      run: (_ctx, { cell }) => actions().setCell(cell)
    }),
    defineOperator<Context, z.ZodObject<{ luminance: z.ZodNumber }>>({
      id: 'studio.setLuminance',
      scope: 'view',
      label: 'Set UI brightness',
      category: 'studio',
      description: 'Sets the LEGO interface luminance (0 for OLED black up to the light range limit).',
      params: z.object({ luminance: z.number().min(0).max(100) }),
      when: () => actions().setLuminance !== undefined,
      run: (_ctx, { luminance }) => actions().setLuminance?.(luminance)
    }),
    defineOperator<Context, z.ZodObject<{ accent: typeof legoAccentSchema }>>({
      id: 'studio.setAccent',
      scope: 'view',
      label: 'Set UI accent',
      category: 'studio',
      description: 'Sets the LEGO interface accent color.',
      params: z.object({ accent: legoAccentSchema }),
      when: () => actions().setAccent !== undefined,
      run: (_ctx, { accent }) => actions().setAccent?.(accent)
    }),
    defineOperator<Context, z.ZodObject<{ corners: typeof legoCornersSchema }>>({
      id: 'studio.setCorners',
      scope: 'view',
      label: 'Set corner style',
      category: 'studio',
      description: 'Sets the LEGO interface corner geometry (squircle or round).',
      params: z.object({ corners: legoCornersSchema }),
      when: () => actions().setCorners !== undefined,
      run: (_ctx, { corners }) => actions().setCorners?.(corners)
    }),
    defineOperator<Context, z.ZodObject<{ id: typeof workspaceIdSchema }>>({
      id: 'workspace.switch',
      scope: 'view',
      label: 'Switch workspace',
      category: 'workspace',
      description: 'Switches the active LEGO board workspace.',
      params: z.object({ id: workspaceIdSchema }),
      when: () => actions().workspaces !== undefined,
      run: (_ctx, { id }) => actions().workspaces?.switchTo(id satisfies WorkspaceId)
    })
  ];
}
