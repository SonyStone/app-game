# ViewCube

A ViewCube puts the camera's orientation in a corner of a 3D viewport. Its labels name the sides of the model. Face centers, edge strips and corner patches choose six face views, twelve edge views and eight corner views. The TypeGPU viewport draws a floor grid, a lit box, a cylinder and a cone with the same camera frame as the cube.

## Interactions

Click a face for a straight-on view, an edge for a two-sided view, or a corner for a three-sided view. Hover or focus highlights matching patches across adjoining faces. Drag on the cube to orbit with a mouse, finger or pen. Releasing within 8° of a preset snaps to it.

Click a roll arrow to turn the image 90°. Hold an arrow and drag around the cube center to roll freely. At an aligned face, adjacent arrows navigate relative to the screen, including after a quarter-turn roll. The compass letters set a cardinal heading while preserving elevation and roll; dragging the ring changes heading continuously. The compass disappears edge-on and below the model.

Home restores the saved three-quarter view. This demo applies every request instantly, including Home. A new gesture keeps ownership until its pointer ends or cancels; a second pointer cannot steer it.

## How to build it

Use `ViewCube` from `@app-game/solid-view-cube`. Inside this repository it comes from source with its styles; the built package needs its `style.css` imported too. The package supplies the hit geometry, native buttons, pointer capture, separate orbit/compass/roll gestures and optional snapping. No copy of its gesture implementation belongs in this entry.

Store the full `ViewOrientation`, including both `direction` and `up`. Direction points from the orbit target toward the camera; screen right is `cross(up, direction)`. Feed the displayed frame back through `orientation` and apply `onNavigate` requests synchronously during drags. The demo projects its GPU scene with these same vectors, so roll also works at Top and Bottom. The lit pipeline follows the transform-gizmo example and Grease Pencil camera conventions. Keep the scene's pivot, distance and projection under host control.

For animated discrete changes, set `animated` and use `interpolateOrientation` on the host's animation clock. Feed each interpolated frame to both camera and cube, interrupt it at gesture start, and set the exact target on completion. The package requests instant changes when reduced motion is preferred. End and cancel requests report lifecycle state; they are not extra movements. Unmount releases capture without host callbacks.

The production consumer is Grease Pencil's `CanvasViewport.tsx`. Its `viewCubeCamera.ts` adapter translates this frame to the renderer's camera and preserves the application's drawing-plane policy during roll.

## Accessibility

Face, edge, corner, compass, adjacent and roll targets are named native buttons. Tab to a visible target and use Enter or Space. Home is also a native button. Keyboard users can reach the discrete views without dragging, and the demo adds a dark focus outline. A short status names the last navigation action; continuous orientation coordinates are not announced on every pointer move.

Known package gap: after a touch drag that produces no native click, the next Home click can be swallowed by stale click suppression. A second click restores the saved view. Clear suppression on a fresh Home press in the package rather than adding a second gesture controller here.

The tiny edge and corner patches are harder to hit with a finger than a face center. Keep the cube large enough for the viewport, retain the package's wider compass hit stroke for coarse pointers, and offer application view commands when precise orientation is essential.
