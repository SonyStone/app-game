import { replacedSettings } from '../../features/brush-editor';
import type { Part, Span } from './board';
import type { Room } from './grid';
import type { LegoServices } from './LegoServices';
import { resolveLook } from './looks';
import { actionParts } from './parts/actions';
import { brushSettingKind } from './parts/brushChannels';
import { colorParts } from './parts/colors';
import type { PartDefinition } from './parts/definition';
import { adjustPart } from './parts/adjust';
import { colorHerePart } from './parts/colorHere';
import { layerHerePart } from './parts/layerHere';
import { layerQuickParts } from './parts/layerQuick';
import { layerParts } from './parts/layers';
import { gridSizePart, uiBrightnessPart } from './parts/options';
import { presetPart, recentBrushParts } from './parts/presets';
import { penPressureKind, pressureCurvePart } from './parts/pressureCurve';
import { brushValueParts, valueParts } from './parts/values';
import { workspacePart } from './parts/workspace';

/**
 * The box catalogue. Studio-only schema definitions resolve separately; all bindings remain inert until mounted. The
 * pen's pressure curve follows Pressure calibration, the action that opens the same curve's window, and the Workspace
 * switch follows Options, the menu that also lists the workspaces.
 */
export const partDefinitions: readonly PartDefinition[] = [
  ...actionParts.flatMap((part): PartDefinition[] =>
    part.kind === 'action:pressure'
      ? [part, pressureCurvePart]
      : part.kind === 'action:options'
        ? [part, workspacePart]
        : [part]
  ),
  ...colorParts,
  ...valueParts,
  ...layerParts,
  layerHerePart,
  adjustPart,
  colorHerePart,
  ...layerQuickParts,
  presetPart,
  ...recentBrushParts
];

/**
 * Exact lookups reject inherited property names; only preset IDs use an open suffix. A kind the brush studio no longer
 * offers resolves to the part that replaced it (see {@link replacedKinds}), so stored boards keep working.
 */
export function partDefinition(kind: string): PartDefinition | undefined {
  const current = currentKind(kind);

  return (
    partDefinitions.find((definition) => definition.kind === current) ??
    outsideParts.find((definition) => definition.kind === current) ??
    (current.startsWith('preset:') && current.length > 'preset:'.length ? presetPart : undefined)
  );
}

/**
 * Parts outside the box: a part per brush number setting, which enter the board from the studio, and the Options
 * sheet's interface sliders (grid size and UI brightness).
 */
export const outsideParts: readonly PartDefinition[] = [...brushValueParts, gridSizePart, uiBrightnessPart];

/**
 * Kinds of parts the brush studio once offered, by the kind that replaced them. The stabilizer's level and Leonardo's
 * stabilization became the one Smoothing level; a stored part keeps its kind and shows Smoothing. The brush's
 * three-handle pressure curve became the pen's own curve (2026-11-19). A Photoshop preset's own Size, Spacing,
 * Hardness, Opacity and Flow became the rows every brush shares, in the same units (`replacedSettings`): its Size
 * and Opacity are the board's Size and Opacity.
 */
export const replacedKinds: Readonly<Record<string, string>> = {
  'value:brush:stabilizer-level': 'value:brush:smoothing',
  'value:brush:stabilization': 'value:brush:smoothing',
  'value:brush:pressure-curve': penPressureKind,
  ...Object.fromEntries(
    Object.entries(replacedSettings).map(([old, current]) => [`value:brush:${old}`, brushSettingKind(current)])
  )
};

/** The kind a stored part's `kind` is now: the one that replaced it, or itself. */
export function currentKind(kind: string) {
  return Object.hasOwn(replacedKinds, kind) ? replacedKinds[kind]! : kind;
}

/** Box order and kind lists come from the definitions, preserving stored identifiers. */
export const boxSections = ['Tools', 'Color', 'Values', 'Layers'].map((title) => ({
  id: title,
  title,
  kinds: partDefinitions
    .filter((definition) => definition.section === title && !definition.studioOnly)
    .map((definition) => definition.kind)
}));

/** Resolves the look of `part`, which has `room` (see `Grid.room`), using the shared look resolver. */
export function lookOf(part: Pick<Part, 'kind' | 'span' | 'looks'>, room: Room) {
  const options = partLooks(part.kind);
  return options && resolveLook(part.looks, part.span, options.looks, options.auto(room), room);
}

/** The group a kind's part fuses with (see `PartGroup`), `undefined` for a kind no definition knows. */
export function partGroup(kind: string) {
  return partDefinition(kind)?.group;
}

/** Available looks and their automatic size choice, absent for parts with a single presentation. */
export function partLooks(kind: string) {
  return partDefinition(kind)?.looks;
}

/** Whether parts of `kind` stretch along rows when docked to a screen edge or clamp on rotation. */
export function partStretch(kind: string) {
  return partDefinition(kind)?.stretch;
}

/** The default cell span a new part of `kind` shows at in the catalog and lands with on the board. */
export function partDefaultSpan(kind: string): Span {
  if (kind === 'floating') {
    return floatingPlateSpan;
  }

  return partDefinition(kind)?.defaultSpan ?? singleCellSpan;
}

const singleCellSpan: Span = { columns: 1, rows: 1 };
const floatingPlateSpan: Span = { columns: 3, rows: 1 };

/** Names a kind from its definition or the library's preset name. Unknown identifiers remain readable. */
export function kindLabel(kind: string, presets: ReturnType<LegoServices['presets']['all']>) {
  const definition = partDefinition(kind);
  return definition?.family === 'preset'
    ? (presets.find((preset) => preset.id === kind.slice('preset:'.length))?.name ?? 'Brush')
    : (definition?.label ?? kind);
}
