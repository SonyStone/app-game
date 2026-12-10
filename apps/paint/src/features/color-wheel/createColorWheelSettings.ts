import { createStoredSettings } from '../../shared/createStoredSettings';
import { gamutMasks, harmonies, type DiskPoint, type GamutMask, type Harmony } from './wheelGeometry';
import { jsonSetting, settingsKeys } from '../../shared/settings/settingsStore';

/**
 * How colors are chosen in the Color panel, remembered on this device: the `square` (HSV plane and hue strip), the
 * perceptual `wheel` or the classic hue `triangle`, with the wheel's harmony, gamut mask and the mask's clockwise rotation in degrees. Storage
 * failures keep the choices for this session. Device state outside the operator and intent system (LEGO's OKLCH wheel
 * reads these settings too): the Color panel writes them directly, never into undo history, an intent tape or a replay.
 */
export function createColorWheelSettings() {
  const { current: settings, update } = createStoredSettings(entry);
  return { settings, update };
}

/** The Color panel's picker and the wheel's guides. */
export type ColorWheelSettings = {
  /** The Color panel's picker: the HSV square, this perceptual wheel, or the classic hue triangle. */
  picker: 'square' | 'wheel' | 'triangle';
  harmony: Harmony;
  mask: GamutMask;
  maskAngle: number;
  /** The corners of the custom mask, before `maskAngle`; see `maskPolygon`. */
  customMask: DiskPoint[];
};

const defaults: ColorWheelSettings = {
  picker: 'square',
  harmony: 'none',
  mask: 'none',
  maskAngle: 0,
  customMask: []
};

function read(parsed: unknown): ColorWheelSettings {
  const stored = parsed as Partial<Record<keyof ColorWheelSettings, unknown>>;
  return {
    picker: stored.picker === 'wheel' || stored.picker === 'triangle' ? stored.picker : 'square',
    harmony: typeof stored.harmony === 'string' && stored.harmony in harmonies ? (stored.harmony as Harmony) : 'none',
    mask:
      typeof stored.mask === 'string' && (stored.mask in gamutMasks || stored.mask === 'custom')
        ? (stored.mask as GamutMask)
        : 'none',
    maskAngle: typeof stored.maskAngle === 'number' && Number.isFinite(stored.maskAngle) ? stored.maskAngle : 0,
    customMask: Array.isArray(stored.customMask)
      ? stored.customMask.filter(
          (point): point is DiskPoint =>
            typeof point === 'object' && point !== null && Number.isFinite(point.x) && Number.isFinite(point.y)
        )
      : []
  };
}

const entry = jsonSetting(settingsKeys.prefs.colorWheel, defaults, read);
