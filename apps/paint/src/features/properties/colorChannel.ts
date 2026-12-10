import { hexToHsv, hsvToHex, type Hsv } from '../color/hsv';
import { hexToWheel, wheelToHex, type WheelColor } from '../color/oklch';
import type { BoundPropertyPath, path } from './propertyPath';

type Foreground = Pick<BoundPropertyPath<typeof path.color.value>, 'path' | 'read'>;

/** Channel projections for `path.color.value`. Hue is in degrees and other channels use [0, 1]. */
export const colorChannel = {
  /** Projects hue, saturation or value. Supply picker intent to retain hue and saturation through black. */
  hsv(property: Foreground, channel: keyof Hsv, intent?: () => Hsv | undefined) {
    return projectChannel(property, channel, hexToHsv, hsvToHex, intent);
  },
  /** Projects OKLCH lightness, gamut-relative chroma or hue using LEGO's perceptual wheel coordinates. */
  oklch(property: Foreground, channel: 'l' | 'c' | 'h', intent?: () => WheelColor | undefined) {
    return projectChannel(property, channel === 'c' ? 's' : channel, hexToWheel, wheelToHex, intent);
  }
};

function projectChannel<Coordinates extends { h: number }>(
  property: Foreground,
  channel: keyof Coordinates,
  fromHex: (color: string, previous?: Coordinates) => Coordinates,
  toHex: (coordinates: Coordinates) => string,
  intent?: () => Coordinates | undefined
) {
  function coordinates() {
    const color = property.read();
    const previous = intent?.();
    return previous && toHex(previous) === color ? previous : fromHex(color, previous);
  }

  return {
    /** Current coordinates, which can be captured once to keep the other channels fixed during a drag. */
    coordinates,
    /** Current channel in the projection's units. */
    read: () => coordinates()[channel],
    /** Composes a hex write and the picker intent the caller can keep when several coordinates share that hex. */
    compose(value: number, base = coordinates()) {
      const component = channel === 'h' ? ((value % 360) + 360) % 360 : Math.min(1, Math.max(0, value));
      const next = { ...base, [channel]: component };
      return { color: toHex(next), intent: next };
    }
  };
}
