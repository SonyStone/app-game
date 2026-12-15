# 3D transform gizmo

A transform gizmo puts constrained movement, rotation and scaling at the selected object's pivot. Switch tools with the glyph buttons or W, E and R. Drag an axis, plane, ring or scale grip. Drag inside the rotation rings to turn freely. Tab focuses a grip; arrow keys adjust it. Escape, pointer cancellation and window blur restore the transform captured at pointerdown.

## Program variants

The preview uses **Grease Pencil**. Its source renderer, `appendWorkplaneGizmo`, supplies the 90 CSS pixel axis length, 1.25 pixel shafts, 14 pixel cone tips with 4.5 pixel radii, plane squares between 26 and 44 pixel-scaled units, translucent fills and front-hemisphere rotation rings at 78% of axis length. Active handles become lighter and two pixels wide. Faint axis guides cross the light viewport. Scale and free rotation extend that source's visual language.

**3ds Max** uses open corner brackets, yellow constraint highlighting, an inner grey trackball silhouette, an outer screen ring and a triangular scale cage. **Maya** uses a yellow center, colored plane squares, cube scale handles and a light-blue camera ring. **Blender** uses colored plane handles, box scale tips, a white view ring and a small white center. The page's source links identify the Autodesk and Blender manual images used. W/E/R are consistent demo shortcuts across variants, rather than a claim about Blender's default keymap.

## Implementation

`createGizmoDrag.ts` has no rendering or Solid dependencies. Axis and plane translation preserve the initial grab offset. Ring drags freeze a basis and accumulate wrapped angular increments, with a projected-tangent fallback for edge-on rings. Scale uses the ratio of distances projected along the frozen axis. Uniform scale uses a fixed screen diagonal with a virtual offset so a center grab starts at one. Both stop at a positive factor of 0.05.

The view ring unwraps pointer angles about the frozen screen pivot. The arcball maps CSS pointer coordinates onto a unit hemisphere, clamps outside points to its rim and returns a quaternion relative to pointerdown. Quaternion composition preserves full 3D orientation. Each gesture freezes the camera, pivot, basis, starting quaternion and scale. Only its pointer ID may update it.

`gizmoGeometry.ts` describes projected polygons, polylines and grips. The TypeGPU renderer expands each line into a pixel-width strip on the CPU, then draws it with 4× MSAA after the lit scene on a fresh depth buffer. The transparent SVG hit paths use those same projected points with pixel-sized tolerances. The canvas draws the grid, lit box, selection edges and gizmo. No SVG paints a visible gizmo. Object scale never changes the gizmo size.

The wordless story moves along X, turns the Z ring, free-rotates, scales X and scales uniformly. Frame captions explain the constraints. Reset, transform readout and instructions are hidden in gallery tiles and storyboards.

## Accessibility and lifetime

Every grip is focusable and named, and tool buttons expose their pressed state. Pointer capture survives highlight and geometry updates. Capture, GPU targets and event listeners are released on disposal without writing reactive state. Other previews' scripted pointers cannot hijack an active gesture.
