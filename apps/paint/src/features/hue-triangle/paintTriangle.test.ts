// @vitest-environment jsdom
import { afterEach, it, vi } from 'vitest';
import { expectPixels, recordingCanvas } from '../../shared/ui/testing/expectPixels';
import { paintTriangle } from './paintTriangle';
import { referenceTriangle } from './testing/referenceTriangle';

afterEach(() => vi.restoreAllMocks());

it.each([44, 176, 648].flatMap((size) => [0, 57, 180, 293].map((hue) => ({ size, hue }))))(
  'keeps rotated triangle pixels at $size px, hue $hue',
  ({ size, hue }) => {
    const { canvas, images } = recordingCanvas(size);

    for (const angle of [hue, hue + 31]) {
      referenceTriangle(canvas, angle, hue);
      paintTriangle(canvas, angle, hue);
      expectPixels(images.at(-2)!, images.at(-1)!);
    }
  }
);
