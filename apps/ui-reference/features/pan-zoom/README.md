# Canvas pan and zoom

A viewport moves your view of a document while its objects keep their own coordinates. A hand drag translates the artwork and text together. Zoom to cursor keeps the document point beneath the cursor fixed; a two-finger gesture keeps that point beneath the moving midpoint while changing scale and rotation.

## Interactions

Drag with the mouse or one finger to pan. The whole demo is a hand-tool region, so dragging a shape also moves the view. Middle-button dragging works too. The pen never pans, matching Paint's reservation of the pen for tools. This reference does not implement a drawing tool.

Wheel to zoom at the cursor. Ctrl-wheel, the form of a trackpad pinch, uses a larger gain. Line deltas become 33 CSS pixels; page deltas use viewport height. Fit shows the entire document and resets rotation; 1:1 centers it at actual size. The plus and minus buttons zoom at the viewport center.

Two fingers pan, pinch and rotate together. Adding or removing a finger rebases the gesture at the current view, so the remaining finger can continue panning. Only the first two admitted pointers determine the transform. Scale is clamped to 0.05–8. There is no inertia in any of the supplied sources, and none has been added here.

The story demonstrates drag-pan, wheel zoom at the cursor, and a two-finger pinch with rotation.

## How to build it

Copy `createViewport.ts` and provide a viewport-size accessor and document bounds. It exposes a view accessor, CSS transform, navigation commands and pointer-ID-based begin/move/end commands. Use viewport-local CSS pixels for all input. Bind its transform to a layer whose transform origin is `0 0`. Fit follows viewport resizing until the first manual navigation; fit restores that behavior.

The anchor and finger-count rebasing come from the SVG editor. Convert the gesture's initial midpoint to world coordinates with the inverse transform. Compute scale from the current distance divided by the initial distance, clamp it, and compute rotation from the signed angle difference. Translate the transformed world anchor back beneath the current midpoint. The same anchor calculation handles wheel zoom even at the limits. Fit and actual-size commands follow the PSD viewer; the scale limits follow Tanki.

Input policy belongs outside the headless math. This demo uses Solid Primitives for owned wheel, window pointer and resize listeners. It follows only IDs that began in its viewport, releases capture on cancellation, blur and unmount, and writes no signals during disposal. It deliberately keeps controls outside the gesture region.

Full editors need tool arbitration. Tanki abandons its tool preview when a second finger starts a pinch and supports Space, middle button or a hand tool for panning. Paint lets one finger operate components and cancels that component gesture when a second finger takes over. This extraction makes the whole document navigable, so it has no component gesture to cancel. It also chooses wheel zoom as its only wheel mode; SVG and Paint include pan-wheel policies that an editor can bind instead using `panBy`.

## Accessibility

Tab to the viewport. Arrow keys pan by 40 CSS pixels, or 160 with Shift. Plus and minus zoom, 0 fits, 1 shows actual size, and Escape ends an active gesture. Native buttons provide fit, actual size and zoom without multi-finger gestures. The viewport has a visible focus outline and an accessible description of its shortcuts. The visible readout reports scale and angle without announcing every pointer move. Rotation is optional navigation, and Fit resets it without a twist gesture.

All view changes follow input directly, with no timed transition or momentum, including when reduced motion is requested. A production canvas still needs a separate accessible representation of its document contents.

The preview hides instructions and status text. Icon buttons retain accessible names on the interactive page.
