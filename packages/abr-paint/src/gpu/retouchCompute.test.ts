import { tgpu } from 'typegpu';
import { expect, it } from 'vitest';
import { retouchComputeEntryPoints } from './retouchCompute';

it('resolves every compute retouch kernel with stable shared bind group slots', () => {
  const wgsl = Object.fromEntries(
    Object.entries(retouchComputeEntryPoints).map(([name, entry]) => [name, tgpu.resolve([entry as never])])
  );
  for (const [name, code] of Object.entries(wgsl)) {
    expect(code, name).toContain('@compute');
  }

  // Dry: group(0)=atlas, group(1)=dry, group(2)=index
  expect(wgsl.dryMixerDepositKernel).toMatch(/@group\(0\) @binding\(4\) var<uniform> params/);
  expect(wgsl.dryMixerDepositKernel).toMatch(/@group\(1\) @binding\(0\) var<storage, read> dispatches/);
  expect(wgsl.dryMixerDepositKernel).toMatch(/@group\(2\) @binding\(0\) var<uniform> index/);

  // Wet Mixer well & deposit share identical group(0)=atlas, group(1)=mixerStep, group(2)=index
  for (const name of ['mixerWellKernel', 'mixerDepositKernel'] as const) {
    expect(wgsl[name], name).toMatch(/@group\(0\) @binding\(4\) var<uniform> params/);
    expect(wgsl[name], name).toMatch(/@group\(1\) @binding\(0\) var<storage, read_write> reservoir/);
    expect(wgsl[name], name).toMatch(/@group\(2\) @binding\(0\) var<uniform> index/);
  }

  // Smudge well & deposit share group(0)=atlas, group(1)=index, group(2)=tool-specific
  for (const name of ['smudgeWellKernel', 'smudgeDepositKernel'] as const) {
    expect(wgsl[name], name).toMatch(/@group\(0\) @binding\(3\) var<storage, read> dabs/);
    expect(wgsl[name], name).toMatch(/@group\(1\) @binding\(0\) var<uniform> index/);
  }
  expect(wgsl.smudgeWellKernel).toMatch(/@group\(2\) @binding\(0\) var oldBank/);
  expect(wgsl.smudgeDepositKernel).toMatch(/@group\(2\) @binding\(0\) var bank/);
});
