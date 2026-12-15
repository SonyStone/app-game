import { comparePngs } from './artifacts.mjs';

/** Compare aligned compositions against transparent paper. Also save the original images and an RGBA difference mask. */
export async function compareStrokes(args, invoke) {
  if (!args.actualPath) {
    await invoke('waitSettled');
  }

  return comparePngs({ ...args, target: 'composed' }, invoke, (expected, actual) => ({
    geometry: strokeGeometry(expected, actual, args.alphaThreshold)
  }));
}

/**
 * Counts lost and added ink. Along the reference's longer axis, compares occupied width and mean ink position
 * across each scanline. For loops and textured brushes these are aggregate cross sections of all visible marks.
 */
export function strokeGeometry(expected, actual, alphaThreshold) {
  const { width, height } = expected;
  if (width !== actual.width || height !== actual.height) {
    throw new Error('Use identical canvas dimensions, zoom and camera for stroke comparisons.');
  }

  let left = width, right = -1, top = height, bottom = -1;
  let missingPixels = 0, extraPixels = 0, referencePixels = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = (y * width + x) * 4 + 3;
      const before = expected.data[alpha] >= alphaThreshold;
      const after = actual.data[alpha] >= alphaThreshold;
      if (before) {
        referencePixels++;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      missingPixels += Number(before && !after);
      extraPixels += Number(!before && after);
    }
  }
  if (!referencePixels || referencePixels === width * height) {
    throw new Error('Use a reference containing both ink and transparent background at the selected alpha threshold.');
  }

  const horizontal = right - left >= bottom - top;
  const start = horizontal ? left : top;
  const end = horizontal ? right : bottom;
  let missingSections = 0, gaps = 0, longestGap = 0, gap = 0;
  let maxWidthDelta = 0, maxCenterShift = 0, comparedSections = 0;
  let seenInk = false;
  for (let i = start; i <= end; i++) {
    let before = 0, after = 0, beforeSum = 0, afterSum = 0;
    for (let j = 0; j < (horizontal ? height : width); j++) {
      const alpha = (horizontal ? j * width + i : i * width + j) * 4 + 3;
      if (expected.data[alpha] >= alphaThreshold) {
        before++;
        beforeSum += j;
      }
      if (actual.data[alpha] >= alphaThreshold) {
        after++;
        afterSum += j;
      }
    }
    maxWidthDelta = Math.max(maxWidthDelta, Math.abs(before - after));
    if (!before) {
      gap = 0;
      seenInk = false;
    } else if (!after) {
      missingSections++;
      gap++;
    } else {
      if (seenInk && gap) {
        gaps++;
        longestGap = Math.max(longestGap, gap);
      }
      seenInk = true;
      gap = 0;
      comparedSections++;
      maxCenterShift = Math.max(maxCenterShift, Math.abs(beforeSum / before - afterSum / after));
    }
  }
  return {
    axis: horizontal ? 'x' : 'y', alphaThreshold, missingPixels, extraPixels,
    missingSections, gaps, longestGap, maxWidthDelta, maxCenterShift: comparedSections ? maxCenterShift : null
  };
}
