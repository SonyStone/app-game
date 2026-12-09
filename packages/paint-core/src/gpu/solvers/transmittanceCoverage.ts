import type { TgpuRoot } from 'typegpu';
import { TILE_SIZE } from '../../brush';
import type { BrushSolverStroke } from '../brushSolver';
import { clearTransmittance, replaceTransmittance } from '../tileTextures';

/** Copy and restore a solver's single r16float coverage channel for tails and evicted tiles. */
export function transmittanceCoverage(
  root: TgpuRoot
): Pick<BrushSolverStroke, 'coverageSources' | 'restoreCoverage' | 'copyCoverage'> {
  return {
    coverageSources: (scratch) => [root.unwrap(scratch.transmittance)],
    restoreCoverage(scratch, pixels, commands) {
      replaceTransmittance(root.device, root.unwrap(scratch.transmittance), pixels[0], commands);
    },
    copyCoverage(scratch, source, commands) {
      if (source) {
        commands
          .encoder()
          .copyTextureToTexture(
            { texture: root.unwrap(source.transmittance) },
            { texture: root.unwrap(scratch.transmittance) },
            [TILE_SIZE, TILE_SIZE]
          );
      } else {
        clearTransmittance(commands.encoder(), scratch.transmittanceRender);
      }
    }
  };
}
