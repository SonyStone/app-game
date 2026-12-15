import { defineFeature } from '../../src/feature';

export default defineFeature({
  title: 'Navigation puck',
  summary: 'A floating control divides canvas navigation into a pan centre, zoom segment and rotation ring.',
  aliases: [
    { name: 'Navigation widget', where: 'Canvas editors' },
    { name: 'SteeringWheels', where: 'Autodesk' },
    { name: 'Navigation gizmo', where: 'Blender viewport' },
    { name: 'View puck' },
    { name: 'On-screen pan/zoom/rotate control' }
  ],
  misnomers: [
    'the round thing that moves the canvas',
    'floating camera wheel',
    'joystick for zoom and rotate',
    'круг для перемещения холста',
    'шайба навигации',
    'колесо масштаба и поворота'
  ],
  tags: [
    'canvas',
    'workspace',
    'overlay',
    'navigation',
    'gesture:drag',
    'gesture:rotate',
    'input:mouse',
    'input:touch',
    'input:pen',
    'input:pen-hover',
    'input:barrel-button',
    'input:keyboard',
    'origin:paint'
  ],
  parts: [
    {
      part: 'launcher',
      name: 'Navigation launcher',
      role: 'Opens a one-shot puck for touch, mouse or keyboard users.'
    },
    {
      part: 'surface',
      name: 'Viewport',
      role: 'Receives invocation and supplies the centre pivot for zoom and rotation.'
    },
    { part: 'document', name: 'Document', role: 'Shows the accumulated camera transform.' },
    {
      part: 'puck',
      name: 'Navigation puck',
      role: 'Clamps inside the viewport and hides during a captured operation.'
    },
    {
      part: 'pan',
      name: 'Pan centre',
      role: 'Moves the document by the pointer delta.',
      phrase: 'the middle of the wheel'
    },
    { part: 'zoom', name: 'Zoom segment', role: 'Drag up to enlarge or down to shrink around the viewport centre.' },
    {
      part: 'rotate',
      name: 'Rotation ring',
      role: 'Drag around the viewport centre; Shift snaps to absolute 15° steps.'
    },
    { part: 'status', name: 'View readout', role: 'Reports zoom, clockwise angle and invocation mode.' }
  ],
  motion: [
    {
      part: 'document',
      when: 'drag',
      property: 'transform',
      change: 'Incremental translation, scale and clockwise rotation; no interpolation.',
      durationMs: 0,
      easing: 'linear'
    },
    {
      part: 'puck',
      when: 'operation release',
      property: 'position / opacity',
      change: 'Held and pinned pucks reappear at the clamped release point; one-shot pucks close.',
      durationMs: 0,
      easing: 'linear'
    }
  ],
  pitfalls: [
    {
      rule: 'Use client CSS pixels throughout.',
      why: 'Mixing local coordinates with viewport bounds shifts the pivot and the hit zones when the canvas is offset.'
    },
    {
      rule: 'Clamp the puck plus any surrounding reach.',
      why: 'Keeping only the centre inside the viewport leaves controls beyond the edge; very small viewports centre the puck on that axis.'
    },
    {
      rule: 'Accumulate rotation before snapping.',
      why: 'Rounding every pointer delta loses small movements. The controller unwraps angle seams and skips samples within 16 px of the viewport pivot.'
    },
    {
      rule: 'Track the initiating pointer and release input bindings on disposal.',
      why: 'Another touch or preview must not steer an active operation. Capture, Escape, blur and resize must not leave navigation stuck.'
    },
    {
      rule: 'Detect hovering pen button changes as well as pointerdown.',
      why: 'Android Chrome can report a barrel press only through nonzero buttons on pointermove. Contact pressure and pointer ownership keep pen drawing from toggling the puck.'
    },
    {
      rule: 'Keep invocation separate from action selection.',
      why: 'Right-drag waits for 30 px of travel and excludes a 12 px centre dead zone; directly pressing a zone starts immediately.'
    }
  ],
  related: [
    {
      slug: 'marking-menu',
      relation: 'The ring of discrete actions around the puck; a PuckPicker can give right-drags to this menu.'
    },
    {
      slug: 'pan-zoom',
      relation: 'Manipulates the same camera directly on the canvas, rather than through separate on-screen zones.'
    },
    { slug: 'minimap', relation: 'Navigates by a miniature overview instead of a floating relative control.' }
  ],
  sources: [
    {
      label: 'Paint, using the shared navigation puck',
      href: '/paint',
      author: 'this workspace'
    }
  ],
  implementations: [
    { label: 'Shared gesture controller', path: 'packages/navigation-puck/src/controller.ts' },
    { label: 'Pointer ownership, barrel buttons and hotkeys', path: 'packages/navigation-puck/src/input.ts' },
    { label: 'Shared Solid control', path: 'packages/navigation-puck/src/NavigationPuck.tsx' },
    { label: 'Integration guide', path: 'packages/navigation-puck/README.md' },
    { label: 'Paint', path: 'apps/paint' },
    { label: 'Grease Pencil', path: 'apps/grease-pencil-typegpu' }
  ],
  story: async (play) => {
    await play.frame('The illustrated document sits in the viewport. Right click summons navigation.');
    await play.click({ part: 'surface', x: 0.5, y: 0.5 }, { button: 'secondary' });
    await play.wait(200);
    await play.frame('The centre pans, the lower segment zooms and the outer ring rotates.');
    await play.drag({ part: 'surface', x: 0.64, y: 0.56 }, { from: 'pan', durationMs: 700 });
    await play.frame('Dragging the centre translates the document. One operation closes the puck.');
    play.use('pen', { hover: true });
    await play.click({ part: 'surface', x: 0.5, y: 0.5 }, { button: 'secondary' });
    await play.drag({ part: 'surface', x: 0.5, y: 0.26 }, { from: 'zoom', durationMs: 700 });
    await play.frame('Dragging the lower segment upward enlarges the document around the viewport centre.');
    await play.click({ part: 'surface', x: 0.5, y: 0.5 }, { button: 'secondary' });
    await play.moveTo('rotate');
    play.keys('Shift');
    play.down();
    await play.moveTo({ part: 'surface', x: 0.28, y: 0.24 }, { durationMs: 700 });
    await play.frame('The puck hides during rotation. Shift snaps the accumulated angle to 15° steps.');
    play.up();
    play.keys();
    await play.wait(250);
    await play.frame('Release keeps the transformed view and returns to the canvas.');
  }
});
