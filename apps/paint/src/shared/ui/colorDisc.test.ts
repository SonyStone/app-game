// @vitest-environment jsdom
import { afterEach, it, vi } from 'vitest';
import { paintDisc } from './colorDisc';
import { expectPixels, recordingCanvas } from './testing/expectPixels';
import { referenceDisc } from './testing/referenceDisc';

afterEach(() => vi.restoreAllMocks());

it.each([44, 176, 648].flatMap((size) => [0, 57, 180, 293].map((hue) => ({ size, hue }))))(
  'keeps HSV disc pixels at $size px, hue $hue',
  ({ size, hue }) => {
    const { canvas, images } = recordingCanvas(size);

    referenceDisc(canvas, hue, size);
    paintDisc(canvas, hue, size);
    expectPixels(images[0]!, images[1]!);
  }
);
