import { blendModes, type BlendMode } from '@app-game/paint-gpu/blendModes';
import type { PsdBlend } from '@app-game/psd';

/** The codec's name of `blend`: it names the modes as Paint does, in camel case. */
export function psdBlend(blend: BlendMode): PsdBlend {
  return blend.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase()) as PsdBlend;
}

/** The mode of `blend`; Pass Through, which belongs to groups, and names the codec may add read as Normal. */
export function paintBlend(blend: string): BlendMode {
  const mode = blend.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`) as BlendMode;
  return blendModes.includes(mode) ? mode : 'normal';
}
