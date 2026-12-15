import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: '3D transform gizmo',
  summary: 'Move, rotate freely and scale a box with screen-sized manipulators from four 3D editors.',
  aliases: [
    { name: 'Move/rotate gizmo' },
    { name: 'Manipulator', where: 'Maya' },
    { name: 'Transform handles', where: 'Unity' },
    { name: 'Gizmo', where: 'Blender' },
    { name: 'TransformControls', where: 'three.js' }
  ],
  misnomers: [
    'three arrows on an object',
    '3D move tool',
    'rings around a selected object',
    'стрелки перемещения объекта',
    'круги вращения в 3D',
    'квадратик между осями'
  ],
  tags: [
    'workspace',
    'canvas',
    'gesture:drag',
    'gesture:rotate',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:keyboard'
  ],
  variants: [
    {
      id: 'grease-pencil',
      name: 'Grease Pencil',
      note: 'The source app’s thin 90 px arrows and front-half rings, extended with scale and trackball controls.'
    },
    {
      id: '3ds-max',
      name: '3ds Max',
      note: 'Corner brackets, a grey virtual trackball and outer screen ring, and a triangular scale cage.'
    },
    { id: 'maya', name: 'Maya', note: 'Yellow center handle, camera-facing blue ring and cube scale grips.' },
    { id: 'blender', name: 'Blender', note: 'White view ring and center circle, colored planes and box scale tips.' }
  ],
  parts: [
    { part: 'box', name: 'Selected box', role: 'Retains a quaternion orientation, position and per-axis scale.' },
    ...['move', 'rotate', 'scale'].map((mode) => ({
      part: `mode-${mode}`,
      name: `${mode} tool`,
      role: 'Glyph button; W, E and R also select tools.'
    })),
    ...['x', 'y', 'z'].flatMap((axis) => [
      { part: `${axis}-axis`, name: `${axis.toUpperCase()} arrow`, role: 'Moves along a frozen world axis.' },
      { part: `${axis}-ring`, name: `${axis.toUpperCase()} ring`, role: 'Rotates about the frozen axis.' },
      {
        part: `${axis}-scale`,
        name: `${axis.toUpperCase()} scale`,
        role: 'Scales one dimension by the ratio of projected distances.'
      }
    ]),
    ...['xy', 'xz', 'yz'].map((plane) => ({
      part: `${plane}-plane`,
      name: `${plane.toUpperCase()} plane`,
      role: 'Moves in a frozen world plane with a preserved grab offset.'
    })),
    { part: 'screen-plane', name: 'Screen plane', role: 'Moves parallel to the camera.' },
    { part: 'view-ring', name: 'View ring', role: 'Rotates about the frozen camera axis.' },
    { part: 'trackball', name: 'Virtual trackball', role: 'Maps pointer positions onto a sphere for free rotation.' },
    { part: 'uniform-scale', name: 'Uniform scale', role: 'Changes all dimensions together from the center.' },
    { part: 'readout', name: 'Transform readout', role: 'Reports position and scale on the page; hidden in previews.' },
    { part: 'reset', name: 'Reset', role: 'Restores the initial transform; hidden in previews.' }
  ],
  motion: [
    {
      part: 'box',
      when: 'drag',
      property: 'position, quaternion orientation and per-axis scale',
      change: 'Tracks the constrained pointer without easing',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Keep object orientation as a quaternion and scale separately.',
      why: 'Adding Euler angles loses the intended composition after free rotation; scaling the gizmo with the object changes picking distances.'
    },
    {
      rule: 'Freeze projected scale distances and reject center or collapsed axis grabs.',
      why: 'A near-zero denominator amplifies pointer noise. This demo limits scale factors to positive values of at least 0.05.'
    },
    {
      rule: 'Freeze origin, basis, projection and grab offset at pointerdown.',
      why: 'Recomputing constraints from the moving object produces drift or feedback.'
    },
    {
      rule: 'Reject collapsed projected axes.',
      why: 'An axis pointing at the camera has no stable screen direction; division by its tiny length amplifies noise.'
    },
    {
      rule: 'Use a tangent for edge-on rings and reject parallel plane rays.',
      why: 'A nearly parallel ray cannot give a stable plane intersection.'
    },
    {
      rule: 'Accumulate wrapped angular increments.',
      why: 'Subtracting two absolute atan2 angles jumps by a full turn at the branch cut.'
    },
    {
      rule: 'Keep picking geometry consistent with drawing.',
      why: 'The source shares plane squares and front-ring segments between rendering and hit testing; here the GPU and the SVG hit shapes project with one camera.'
    },
    {
      rule: 'Track one pointer and restore the start transform on cancellation.',
      why: 'Other touches must not hijack the drag, and Escape or capture loss should not commit a partial transform.'
    }
  ],
  related: [
    {
      slug: 'transform-box',
      relation: 'The 2D form uses edge and corner handles instead of world-axis arrows and plane constraints.'
    }
  ],
  sources: [
    { label: 'Grease Pencil workplane gizmo', href: '/grease-pencil-typegpu', author: 'this workspace' },
    {
      label: '3ds Max transform gizmos',
      href: 'https://help.autodesk.com/cloudhelp/2024/ENU/3DSMax-Basics/files/GUID-D97C423B-1AD4-46EA-892B-3A807823892C.htm'
    },
    {
      label: 'Maya move manipulator',
      href: 'https://help.autodesk.com/cloudhelp/2022/ENU/Maya-Basics/files/GUID-ABF1A141-7860-4234-889B-00278F20B9A3.htm'
    },
    {
      label: 'Maya rotate manipulator',
      href: 'https://help.autodesk.com/cloudhelp/2020/ENU/MayaLT-Basics/files/GUID-169906C5-CBC4-45CD-8DFB-F716D51D6168.htm'
    },
    {
      label: 'Maya scale manipulator',
      href: 'https://help.autodesk.com/cloudhelp/2023/ENU/Maya-Basics/files/GUID-09D0E733-74DF-44E2-937A-C857001E45B2.htm'
    },
    {
      label: 'Blender transformation gizmos',
      href: 'https://docs.blender.org/manual/en/2.81/scene_layout/object/editing/transform/control/gizmos.html'
    }
  ],
  implementations: [
    { label: 'Headless screen-to-world math', path: 'apps/ui-reference/features/transform-gizmo/createGizmoDrag.ts' },
    {
      label: 'Frozen rotation plane and tangent fallback',
      path: 'apps/grease-pencil-typegpu/src/features/interaction/gizmoRotation.ts'
    },
    {
      label: 'Frozen translation plane',
      path: 'apps/grease-pencil-typegpu/src/features/interaction/gizmoPlaneDrag.ts'
    },
    {
      label: 'Axis drag and hit testing',
      path: 'apps/grease-pencil-typegpu/src/features/interaction/workplaneGizmoInteraction.ts'
    },
    { label: 'Shared square and ring geometry', path: 'apps/grease-pencil-typegpu/src/render/gizmoGeometry.ts' },
    { label: 'Axis arrow rendering', path: 'apps/grease-pencil-typegpu/src/render/meshOverlays.ts' }
  ],
  story: async (play) => {
    await play.frame('Move: screen-sized axes and plane handles surround the selected box.');
    await play.moveTo('x-axis');
    play.down();
    await play.moveTo('x-axis-end', { durationMs: 900 });
    play.up();
    await play.frame('The X arrow moves the box along one frozen axis.');
    await play.click('mode-rotate');
    await play.moveTo('z-ring');
    play.down();
    await play.moveTo({ part: 'viewport', x: 0.45, y: 0.72 }, { durationMs: 900 });
    play.up();
    await play.frame('The Z ring turns the box about its pivot.');
    await play.moveTo('trackball');
    play.down();
    await play.moveTo({ part: 'trackball', x: 1.5, y: 0 }, { durationMs: 900 });
    play.up();
    await play.frame('The virtual trackball changes the full 3D orientation.');
    await play.click('mode-scale');
    await play.moveTo('x-scale');
    play.down();
    await play.moveTo('x-scale-end', { durationMs: 900 });
    play.up();
    await play.frame('An axis scale handle stretches one dimension.');
    await play.moveTo('uniform-scale');
    play.down();
    await play.moveTo({ part: 'uniform-scale', x: 2, y: -1 }, { durationMs: 900 });
    play.up();
    await play.frame('The center scales every dimension by the same factor.');
    await play.wait(650);
  }
});
