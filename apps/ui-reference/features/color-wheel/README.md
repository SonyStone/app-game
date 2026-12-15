# Colour wheel with gamut mask

A hue ring wraps a saturation/value triangle. Turning the ring rotates the triangle so its pure-hue corner points at the current hue. GIMP, Krita and Painter use this arrangement. A gamut mask instead lays a polygon over a colour disk to restrict a painting's palette, as in James Gurney's palette planning and Krita's masks.

## Interactions

In HSV triangle mode, drag the ring to turn hue; press or drag inside the triangle to choose saturation and value. The three corners represent the pure hue, white and black. A drag that starts in the triangle stays there even when it travels past an edge. Empty space between the triangle and ring starts nothing.

In Gamut mask mode, the disk maps hue to angle and saturation to radius at the selected colour's fixed OKLab lightness. Drag square corners to reshape the mask. Drag a small edge dot to insert a corner. Double-tap a corner within 350 ms to remove it. The mask keeps at least three and at most sixteen corners. Editing the polygon does not change the selected colour until the next pick. Crossed edges use even-odd containment.

Click an excluded colour to see the difference between the dashed requested point and the solid selection thumb on the nearest mask edge. Live follows colour edits; Set changes on release, cancellation, lost capture, window blur or keyboard completion. Mask edits settle without changing the colour. Mouse, touch and pen share the same pointer path, with only the initiating pointer allowed to move it.

## How to build it

Copy `createColorWheel.ts`, the geometry modules and colour conversions. Supply a controlled lowercase `#rrggbb` accessor, update it in `onChange`, and persist in `onSettle`. The controller retains the precise HSV or OKLCH coordinates while converting them still produces the controlled hex. Hue survives grey; saturation also survives black in HSV.

`triangleGeometry.ts` extracts barycentric mapping and nearest-edge projection from Paint. `hitWheel` adds explicit ring/triangle hit testing so the gap cannot begin an edit. `wheelGeometry.ts` extracts normalized disk coordinates, harmony offsets, presets, polygon editing and clamping. It also guards coincident edge endpoints. The demo uses the controller's polygon commands directly. These modules do not require a canvas or DOM.

The canvas paints only the colour field. A transparent SVG supplies focusable handles, masked shading and selection markers. Both share a 240-unit view box. Solid Primitives observes the canvas size and owns global pointer listeners; one pending animation frame coalesces repaints. The colour field is cached separately from its overlays, rasterized at 220 units, and scaled onto a device-pixel-ratio canvas. Frame requests, listeners and pointer capture are released on disposal without writing reactive state.

This example keeps the disk lightness fixed and omits harmony controls, mask rotation and presets from the UI. The extracted geometry includes harmony offsets and mask presets. Paint's linked Coolorus variant adds an RYB hue ring and a lightness lock. Those require a different hue mapping and colour adjustment, so they are not switches in this demo. The [plain colour picker](/ui-reference/color-picker) covers an SV square and editable colour fields.

## Accessibility

Tab reaches the mode buttons, hue slider, selection thumb and mask handles. On the ring, Left/Right changes hue by one degree. In the triangle, Left/Right changes saturation and Up/Down changes value by one percent. On the disk, Left/Right changes hue and Up/Down changes saturation, with every pick clamped to the mask. Shift multiplies colour steps by ten. Key release or blur settles the colour edit.

Mask corners move with arrow keys in normalized 0.02 steps; Delete or Backspace removes them. Enter or Space on an edge dot inserts a corner. Slider labels announce both dimensions through value text, rather than relying on colour alone. The grey frame and separate textual live/set values remain readable without interpreting the colour field. No timed animation is required to operate the control.

Previews show the wheel and mask without window chrome. Triangle and hexagon buttons switch modes; live/settled hex readouts and instructions stay on the feature page.
