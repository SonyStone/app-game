import type { GraphPass } from './renderGraph';

/** Graph values for composition, presentation and work that follows the viewport draw. */
export type FrameResource = 'stackTextures' | 'blendedStack' | 'composed' | 'swapchain' | 'refinement' | 'notification' | 'capture';

/** Frame passes in declaration order. Named conditions are evaluated by the composer at execution time. */
export const frameComposerPasses = [
  {
    name: 'clear-composition',
    inputs: [],
    outputs: ['stackTextures'],
    priority: 'viewport-present',
    clip: 'damage',
    damageOnly: true
  },
  {
    name: 'compose-layers',
    inputs: ['stackTextures'],
    outputs: ['blendedStack'],
    priority: 'interactive-stroke',
    clip: 'damage'
  },
  {
    name: 'resolve-viewport',
    inputs: ['blendedStack', 'stackTextures'],
    outputs: ['composed'],
    priority: 'viewport-present',
    clip: 'damage',
    condition: 'preview-not-held'
  },
  {
    name: 'present-viewport',
    inputs: ['composed'],
    outputs: ['swapchain'],
    priority: 'viewport-present',
    clip: 'viewport'
  },
  {
    name: 'schedule-present-callback',
    inputs: ['swapchain'],
    outputs: ['notification'],
    priority: 'present-callback',
    clip: 'viewport',
    condition: 'has-present-callback'
  },
  {
    name: 'upload-virtual-pages',
    inputs: [],
    outputs: ['refinement'],
    priority: 'virtual-page-refine',
    clip: 'viewport',
    condition: 'has-virtual-page-refinements'
  },
  {
    name: 'copy-presented-pixels',
    inputs: ['swapchain'],
    outputs: ['capture'],
    priority: 'readback',
    clip: 'viewport',
    debugOnly: true
  }
] as const satisfies readonly (Omit<GraphPass<unknown, FrameResource>, 'when' | 'run'> & {
  condition?: string;
  debugOnly?: boolean;
})[];
