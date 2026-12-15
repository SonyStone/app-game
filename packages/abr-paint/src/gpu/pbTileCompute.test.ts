import { tgpu } from 'typegpu';
import { expect, it } from 'vitest';
import { pbTileComputeEntryPoints } from './pbTileCompute';

it('resolves every single-pass Paintbrush compute kernel to valid WGSL', () => {
  const wgsl = Object.fromEntries(
    Object.entries(pbTileComputeEntryPoints).map(([name, entry]) => [name, tgpu.resolve([entry as never])])
  );
  for (const [name, code] of Object.entries(wgsl)) {
    expect(code, name).toContain('@compute');
  }

  expect(wgsl.pbPrimaryComputedKernel).not.toContain('var<storage, read> pixels');
  expect(wgsl.pbPrimarySampledKernel).toContain('textureSampleLevel');
  expect(wgsl.pbSecondarySampledKernel).toContain('textureSampleLevel');
});
