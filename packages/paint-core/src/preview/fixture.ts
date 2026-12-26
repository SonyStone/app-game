/** Pixel ramps expose blur/sharpen ringing; the translucent middle band exposes Sample All Layers. */
export function retouchFixture(width: number, height: number, dpr: number) {
  const layer = new Uint8Array(width * height * 4),
    below = new Uint8Array(layer.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const gray = 50 + (Math.floor(x / dpr) % 32) * 4;
      const alpha = y > height * 0.35 && y < height * 0.65 ? 128 : 255;
      const value = Math.round((gray * alpha) / 255);
      layer[i] = value;
      layer[i + 1] = value;
      layer[i + 2] = value;
      layer[i + 3] = alpha;
      const stripe = Math.floor(y / (8 * dpr)) % 2;
      below[i] = stripe ? 55 : 170;
      below[i + 1] = stripe ? 100 : 115;
      below[i + 2] = stripe ? 145 : 60;
      below[i + 3] = 255;
    }
  return { layer, below };
}

/**
 * Upright bars of paint on the ground `rgb`, for a library's small sample of a brush that works on the paint that is
 * there: even a weak smudge bends their edges, and a blur softens them, where a ramp would hide it.
 */
export function barsFixture(width: number, height: number, rgb: readonly number[]) {
  const pixels = new Uint8Array(width * height * 4);
  const light = rgb.reduce((sum, channel) => sum + channel, 0) / 3 < 128;
  const bar = rgb.map((channel) => Math.round(channel + ((light ? 255 : 0) - channel) * barStrength));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixels.set([...(x % barPitch < barWidth ? bar : rgb), 255], (y * width + x) * 4);
    }
  }

  return pixels;
}

const barPitch = 12;
const barWidth = 5;
/** How far a bar stands out from the ground towards white or black. */
const barStrength = 0.38;
