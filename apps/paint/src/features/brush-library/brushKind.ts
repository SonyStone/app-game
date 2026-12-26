import { record } from '@app-game/abr-brush/form';
import type { Brush } from '@app-game/paint-core/brush';

/**
 * What strokes of `brush` do to a drawing, by the Photoshop tool it was made for: most brushes paint (`brush`), a
 * `pencil` with hard edges, and the others work on the paint that is there. Paint's own brushes paint or erase.
 */
export function brushKind(brush: Partial<Pick<Brush, 'tool' | 'engine'>>) {
  if (brushErases(brush)) {
    return 'eraser';
  }

  const tool = brush.engine?.id === 'abr' ? record(record(record(brush.engine.settings).values).tool).type : undefined;
  return typeof tool === 'string' && Object.hasOwn(kinds, tool) ? kinds[tool as keyof typeof kinds] : 'brush';
}

const kinds = { PcTl: 'pencil', SmTl: 'smudge', MixB: 'mixer', ShTl: 'sharpen', BlTl: 'blur' } as const;

/**
 * Whether strokes of `brush` erase rather than paint: Paint's eraser (`tool: 'eraser'`), an ABR brush in the Clear
 * mode, as the eraser makes of a brush it erases with (`clearAbrBrush`), and a Photoshop Eraser Tool preset. A preview
 * of such a brush needs paint under it to show anything.
 */
export function brushErases(brush: Partial<Pick<Brush, 'tool' | 'engine'>>) {
  if (brush.tool === 'eraser') {
    return true;
  }

  if (brush.engine?.id !== 'abr') {
    return false;
  }

  const settings = record(brush.engine.settings);
  const tool = record(record(settings.values).tool);
  return settings.blendMode === 'Cler' || tool.type === 'ErTl' || tool.mode === 'Cler';
}
