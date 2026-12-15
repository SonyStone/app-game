# Awareness HUD

An awareness HUD explains who suspects a hidden player and how close detection is. The blue directional disc is the player; warm-coloured discs are watchers on a light map. The scene stays clear while hidden. Each suspicious watcher gains an eye, the bar reports the highest suspicion, and a red screen rim warns when any watcher actually sees the player.

## Interactions

Drag the blue player token with a mouse, touch or pen into either view cone. Suspicion rises at 0.65 per second inside a cone and decays at 0.5 per second outside. In this demo a watcher sees the player when its suspicion reaches one. Leaving its cone starts decay and ends detection immediately. These rates and detection rules are demo policy, not rules imposed by the HUD.

The eye appears above 0.02 suspicion. Its pupil opacity follows `0.35 + 0.65 × suspicion`; a red pupil means detected. The bar follows the most suspicious watcher. Pan camera shifts the world horizontally so you can check that the eyes remain attached to the watchers. The player also moves with arrow keys while focused.

## How to build it

`awarenessHud` accepts normalized suspicion and an authoritative `sees` flag per watcher. It returns eye visibility, pupil opacity and state, the maximum suspicion, a percentage bar, a count of seeing watchers, and binary rim opacity. The extraction clamps invalid or out-of-range suspicion, while preserving Tanki's threshold, formula and maximum aggregation.

Render the rim as an absolutely positioned layer with `inset: 0` over the entire game viewport. Use `pointer-events: none`, two red inset shadows, and an opacity transition of 150 ms. In a full-page game, the viewport must itself fill the screen. This reference contains the warning within its demo viewport.

Call `worldToScreen` with the current world point, top-left camera position, visible world extent and viewport size in CSS pixels. Apply fixed icon offsets after projection. This demo uses a flat top-down camera and a 30 px vertical offset so the eyes fit small previews; Tanki uses a 48 px offset. A perspective game should supply its engine's projection before applying the same pixel offsets. Recompute positions on every camera or world update and on resize. Never scale overlay coordinates by devicePixelRatio.

The source also includes a hold-to-grab progress ring. That contextual interaction is separate from detection and is not copied here. The headless file contains no DOM or Solid dependencies. The demo owns its frame loop and uses Solid Primitives for resize and pointer listeners, with cleanup on disposal.

## Accessibility

Hidden, Suspected and Spotted are text states announced through a polite status region only when the state changes. The meter has a label and numerical value, so red is not the only indication of detection. Tab to the player token and use arrow keys instead of dragging; Pan camera is a keyboard button with a pressed state. Focus rings remain visible. Decorative cones, eyes and rim do not receive focus or pointer hits. Reduced-motion preference removes the rim fade.

The gallery and storyboard hide instructions, status readouts and clear/reset controls. The feature page retains them for manual use. The shared `src/gpu/arena/renderer.ts` draws a light ground grid and plain obstacles with instanced TypeGPU SDF shapes, restrained shading and soft shadows. Actors are discs with heading notches; secondary actors use a warm colour. The widget stays in DOM/SVG. The SDF technique comes from `apps/tanki/src/damage/renderer.ts`; the scene objects and colours are generic.
