import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'ViewCube',
  summary:
    'A labelled cube in a viewport corner chooses face, edge and corner views, or orbits the camera when dragged.',
  aliases: [
    { name: 'ViewCube', where: 'Autodesk' },
    { name: 'Navigation cube', where: 'FreeCAD, Onshape' },
    { name: 'Orientation gizmo', where: 'Blender' },
    { name: 'Axis gizmo', where: 'Blender' },
    { name: 'Axis triad', where: 'CAD viewports; often only axes rather than a cube' }
  ],
  misnomers: [
    'little cube in the corner that turns the model',
    'click top or front to rotate the camera',
    '3D compass thing',
    'кубик в углу для поворота модели',
    'нажать на грань и посмотреть сверху',
    'оси для вращения камеры'
  ],
  tags: [
    'canvas',
    'navigation',
    'workspace',
    'hud',
    'gesture:tap',
    'gesture:drag',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  parts: [
    {
      part: 'scene',
      name: 'Viewport',
      role: 'A TypeGPU floor grid and lit objects projected from the same direction and up vectors as the widget.'
    },
    { part: 'cube', name: 'Orientation cube', role: '26 shared directions across six faces; drag a patch to orbit.' },
    { part: 'face', name: 'Face center', role: 'The Front button chooses a canonical straight-on view.' },
    {
      part: 'edge',
      name: 'Edge strip',
      role: 'Top Front chooses a two-sided view; both adjoining patches highlight together.'
    },
    {
      part: 'corner',
      name: 'Corner patch',
      role: 'Top Front Right chooses a three-sided view; three adjoining patches share the target.'
    },
    {
      part: 'roll',
      name: 'Roll arrow',
      role: 'Click for a clockwise 90° turn, or hold and drag around the center for continuous roll.'
    },
    { part: 'home', name: 'Home', role: 'Restores the saved three-quarter view, including its screen-up vector.' },
    {
      part: 'status',
      name: 'Navigation status',
      role: 'Names the last action without announcing continuous camera coordinates.'
    }
  ],
  motion: [
    {
      part: 'cube',
      when: 'preset, roll, adjacent or Home',
      property: 'camera direction and up',
      change: 'changes instantly to the requested frame, shared with the GPU viewport',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'scene',
      when: 'drag',
      property: 'camera projection',
      change: 'follows orbit, compass or roll requests directly; orbit release snaps within 8°',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Carry screen-up with direction.',
      why: 'Direction alone loses roll and cannot define heading at exact Top or Bottom.'
    },
    {
      rule: 'Use one displayed frame for the cube and scene.',
      why: 'Independent cube animation makes its labels disagree with the actual camera.'
    },
    {
      rule: 'Keep one pointer owner per gesture.',
      why: 'Another finger or another preview must not steer or finish an active drag.'
    },
    {
      rule: 'Separate orbit, compass and roll drags.',
      why: 'Each uses a different axis; roll pauses and rebases when crossing the center to prevent a half-turn jump.'
    },
    {
      rule: 'Navigate adjacent views relative to screen-up.',
      why: 'World-axis shortcuts reverse or change meaning after rolling the camera.'
    },
    {
      rule: 'Hide edge-on compass hit targets as well as the ring.',
      why: 'Invisible controls would intercept cube input.'
    },
    {
      rule: 'Let external updates cancel gestures and stop host animation at drag start.',
      why: 'A stale gesture or animation can otherwise overwrite the new camera.'
    }
  ],
  related: [
    {
      slug: 'navigation-puck',
      relation: 'A puck steers continuously with a held displacement; a cube also exposes named orientation presets.'
    },
    {
      slug: 'saved-views',
      relation: 'Saved views restore user-defined camera states; a cube primarily exposes geometric directions.'
    },
    {
      slug: 'minimap',
      relation: 'A minimap locates the viewport in a larger plane; this widget describes its 3D orientation.'
    }
  ],
  sources: [
    { label: 'Grease Pencil viewport and camera adapter', href: '/grease-pencil-typegpu', author: 'this workspace' }
  ],
  implementations: [
    { label: 'Controlled orientation widget used by this demo', path: 'packages/solid-view-cube/src/ViewCube.tsx' },
    { label: 'Captured pointer, compass and roll gestures', path: 'packages/solid-view-cube/src/pointerGesture.ts' },
    {
      label: 'Orientation, roll and quaternion interpolation contract',
      path: 'packages/solid-view-cube/src/orientation.ts'
    },
    { label: '26 targets, screen alignment and 8° snapping', path: 'packages/solid-view-cube/src/cubeGeometry.ts' },
    { label: 'Package usage and integration guide', path: 'packages/solid-view-cube/README.md' },
    {
      label: 'Production ViewCube consumer',
      path: 'apps/grease-pencil-typegpu/src/features/viewport/CanvasViewport.tsx'
    },
    { label: 'Production camera frame adapter', path: 'apps/grease-pencil-typegpu/src/render/viewCubeCamera.ts' },
    { label: 'Renderer navigation requests', path: 'apps/grease-pencil-typegpu/src/render/greaseRenderer.ts' },
    { label: 'Viewport orbit integration', path: 'apps/grease-pencil-typegpu/src/render/viewportCamera.ts' },
    { label: 'Application navigation wiring', path: 'apps/grease-pencil-typegpu/src/App.tsx' }
  ],
  story: async (play) => {
    await play.frame('The saved three-quarter camera includes its screen-up vector.');
    await play.click('face');
    await play.wait(250);
    await play.frame('Click Front for a straight-on view. The scene and cube agree.');
    await play.click('edge');
    await play.wait(250);
    await play.frame('Click the Top Front edge to see two sides.');
    await play.click('corner');
    await play.wait(250);
    await play.frame('Click the Top Front Right corner to see three sides.');
    await play.drag({ part: 'cube', x: 0.85, y: 0.62 }, { from: 'face', durationMs: 800 });
    await play.frame('Drag the cube to orbit. Release near a preset to snap within 8°.');
    await play.click('roll');
    await play.frame('The roll arrow turns the image 90° while retaining the viewing direction.');
    await play.click('home');
    await play.frame('Home returns both model and cube to the saved frame.');
    await play.wait(500);
  }
});
