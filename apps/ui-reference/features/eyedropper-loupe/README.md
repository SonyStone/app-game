# Eyedropper loupe

An eyedropper loupe puts a magnified view of the canvas inside a colour comparison ring. Its upper half shows the candidate colour; its lower half shows the current colour. The square in the hole marks the sampled pixel. The painted strokes are sample content; the controls stay neutral.

## Interactions

The demo starts with the eyedropper armed. Hover a pen or mouse to preview without changing the current colour. Press, drag across the canvas, and release to pick the final pixel. Toggle the tool off to try Alt-press sampling. A cancelled contact changes nothing. The demo samples opaque paper as well as painted ink. The helper also supports null samples that leave the current colour unchanged.

For a pen or mouse the ring is centered on the sample. For touch it sits above the finger with an 18 px gap in this compact demo. Near the top edge it moves left when there is room, otherwise right. The ring is clamped inside the canvas. Its diameter adapts between 76 and 120 px so gallery previews remain legible.

## How to build it

`createLoupe` separates contact tracking from canvas rendering. Pass a cheap asynchronous `preview(point)` reader, a full-detail `pick(point)` reader, and an `apply(colour)` callback. Only release invokes `pick`. Live requests run one at a time and skip stale intermediate positions. Each contact owns its pointer ID. Cancellation, newer contacts, and owner disposal invalidate pending work; errors go to the optional error callback.

`placeLoupe` is a pure placement calculation extracted from Paint's `ColorPickerLoupe`. It preserves the above/left/right rule and adds viewport clamping. Its defaults retain the original 120 px diameter and 40 px gap. The demo uses a smaller gap and adaptive size.

The demo draws opaque paper and coloured dabs with TypeGPU. Its JavaScript sampler evaluates the same elliptical coverage and alpha blending. The DOM magnifier shows an 11 CSS-pixel neighbourhood from that sampler. The production picker reads the last presented GPU frame during movement and requests full detail on release. This reference replaces that engine dependency with callbacks and leaves out persistent layer and averaging settings.

## Accessibility

The tool button exposes its armed state. Tab to the canvas and use arrow keys to move a preview point, Enter to pick, and Escape to cancel. The current swatch has a colour label, and a polite status message announces committed colours. Hover movement stays silent. Picking precise pixels is inherently visual; a complete painting app should also offer text colour entry and named palette choices.

The gallery and storyboards hide instructions, reset controls and status text. The feature page keeps them for manual use. The painting uses the shared TypeGPU paper renderer with spaced, pressure-scaled elliptical dabs; the widget and its hit targets remain DOM/SVG.
