import type { BrushResource } from '@app-game/abr-paint/resources';
import { defaultBrush, type Brush } from '@app-game/paint-core/brush';
import type { PaintTool } from '../../shared/paintTools';
import { applyPreset, type BrushPreset } from '../brush-library';

/** An accepted edit of a preset's document; see `setDocumentEdit`. `base` is the saved document it edits. */
export type DocumentEdit = {
  base: string | undefined;
  engine: Brush['engine'];
  abrDocument: string;
  resources: readonly BrushResource[];
};

/** Canvas tools. `brush` and `eraser` also name the round brush's own `tool`. */
export type { PaintTool } from '../../shared/paintTools';

/** Tools that paint with a brush preset. */
export type BrushSlot = Brush['tool'];

/** How the eraser erases: with the brush, through its engine's Clear, or with its own preset. */
export type EraserMode = 'clear' | 'preset';

/** The tool state at one moment, opaque to callers but for the presets each brush tool uses. */
export type ToolSnapshot = { readonly slots: Readonly<Record<BrushSlot, { readonly preset: string }>> };

/** The preset the brush tools paint with and its selection generation; see the tools' `selection`. */
export type BrushSelection = { readonly preset: string; readonly generation: number };

/**
 * Who owns a field of a brush: the slot whose brush holds it and the id the write ledger records it under, the slot's
 * preset or, for a size while sizes are shared, {@link sharedSizeOwner}; see the tools' `owner`.
 */
export type FieldOwner = { readonly slot: BrushSlot; readonly preset: string };

/** The ledger id of `slot`'s own size while sizes are shared: the size is the tool's, not its preset's. */
export function sharedSizeOwner(slot: BrushSlot) {
  return 'tools.' + slot;
}

export { brushSlots } from '../../shared/paintTools';

/** Presets of a fresh editor, and of a tool whose preset was deleted. */
const defaultPresets: Record<BrushSlot, string> = {
  brush: 'builtin:soft-round',
  eraser: 'builtin:eraser'
};

/** The tools' own fields, versioned in the write ledger under the preset id `''`; see `changedToolFields`. */
export const toolFields = [
  'tools.tool',
  'tools.slot',
  'tools.eraserMode',
  'tools.sharedSize',
  'tools.color',
  'tools.backgroundColor',
  'tools.brush.preset',
  'tools.eraser.preset'
] as const;

/** One of {@link toolFields}. */
export type ToolField = (typeof toolFields)[number];

/** The tools' own fields whose values differ between `before` and `after`. */
export function changedToolFields(before: ToolState, after: ToolState): ToolField[] {
  const value = (state: ToolState, field: ToolField) => {
    const key = field.split('.')[1]!;
    if (key === 'brush' || key === 'eraser') {
      return state.slots[key].preset;
    }

    if (key === 'color' || key === 'backgroundColor') {
      return state.colors[key];
    }

    return state[key as 'tool' | 'slot' | 'eraserMode' | 'sharedSize'];
  };
  return toolFields.filter((field) => value(before, field) !== value(after, field));
}

/** Slot settings as published, before a native document replaces them during restore. */
export type RestoredTools = {
  state: ToolState;
  published: Partial<Record<BrushSlot, Brush>>;
};

/** Brush tool state; stored as is, so changes to its shape need `restoredState` to accept older versions. */
export type ToolState = {
  version: 2;
  tool: PaintTool;
  /** The brush tool whose brush the next stroke uses: the active tool, or the last brush tool while lassoing. */
  slot: BrushSlot;
  /** Each brush tool's preset and current brush; the brush's colors are unused, see `colors`. */
  slots: Record<
    BrushSlot,
    {
      preset: string;
      brush: Brush;
      nativeDocument?: string;
      sampledDocument?: string;
      legacyBrush?: Record<string, unknown>;
    }
  >;
  eraserMode: EraserMode;
  /** Settings changed on the fly, by preset id. */
  changes: Record<string, Partial<Brush>>;
  colors: { color: string; backgroundColor: string };
  sharedSize: boolean;
};

export function initialState(): ToolState {
  const brush = { ...defaultBrush(), backgroundColor: '#ffffff' };
  return {
    version: 2,
    tool: 'brush',
    slot: 'brush',
    slots: {
      brush: { preset: defaultPresets.brush, brush },
      eraser: { preset: defaultPresets.eraser, brush: { ...brush, tool: 'eraser' } }
    },
    eraserMode: 'clear',
    changes: {},
    colors: { color: brush.color, backgroundColor: brush.backgroundColor },
    sharedSize: false
  };
}

/** Keys a preset does not change: the size, while sizes are shared. */
export function sizeKeys(state: Pick<ToolState, 'sharedSize'>): (keyof Brush)[] {
  return state.sharedSize ? ['size'] : [];
}

/** `slot` back on its built-in default preset, keeping the settings the preset does not include. */
export function defaultSlot(
  slot: BrushSlot,
  brush: Brush,
  find: (id: string) => BrushPreset | undefined
): ToolState['slots'][BrushSlot] {
  return { preset: defaultPresets[slot], brush: applyPreset(brush, find(defaultPresets[slot])!) };
}

/** `changes` without their sizes, leaving out presets with no other change. */
export function withoutSizes(changes: ToolState['changes']) {
  const rest: Record<string, Partial<Brush>> = {};
  for (const [id, settings] of Object.entries(changes)) {
    const others = { ...settings };
    delete others.size;

    if (Object.keys(others).length > 0) {
      rest[id] = others;
    }
  }

  return rest;
}
