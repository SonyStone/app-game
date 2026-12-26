import type { Brush } from '../brush';
import { bool, finite, id, oneOf, optional, positive, record, string } from './predicates';

/** Whether `value` holds every setting a stroke reads; an engine checks its own settings when the stroke begins. */
export function validBrush(value: unknown): value is Brush {
  if (!record(value) || !record(value.stroke)) {
    return false;
  }
  const { stroke, engine } = value;
  return string(value.color) && optional(value.backgroundColor, string) && positive(value.size) &&
    finite(value.hardness) && finite(value.flow) && finite(value.opacity) && positive(value.spacing) &&
    bool(value.pressureSize) && bool(value.pressureFlow) && (value.tool === 'brush' || value.tool === 'eraser') &&
    (value.mixing === 'classic' || value.mixing === 'linear') &&
    oneOf(stroke.mode, ['none', 'studio', 'normal', 'smooth', 'stabilizer']) &&
    finite(stroke.normal) && finite(stroke.smooth) && finite(stroke.stabilizer) && bool(stroke.catchUp) &&
    (engine === undefined || (record(engine) && id(engine.id)));
}
