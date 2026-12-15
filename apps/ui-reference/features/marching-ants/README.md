# Marching ants selection outline

A selection is a mask of existing image pixels. Its moving border is shared by rectangle and ellipse marquees, polygonal and freehand lassos, and magic-wand selections. The outline describes the mask's boundary; it does not create or move image content.

The demo drags a rectangle, adds an overlapping ellipse with Shift, subtracts an ellipse with Alt to create a hole, adds a disconnected island, then zooms. Each operation recomputes the combined mask. Internal overlap seams disappear; holes and islands keep separate closed outline rings. The preview contains only the neutral picture, the selection and the scripted pointer.

## What the manuals establish

[Photoshop's marquee documentation](https://helpx.adobe.com/photoshop/desktop/make-selections/get-started-selections/make-selections-with-marquee-tools.html) describes rectangular and elliptical selections and add/subtract modes. [Krita's selections manual](https://docs.krita.org/en/user_manual/selections.html) describes marching ants and an alternative selection-mask display. Its [polygonal selection manual](https://docs.krita.org/en/reference_manual/tools/polygonal_select.html) documents Shift for add and Alt for subtract. [GIMP's selection documentation](https://docs.gimp.org/3.0/en/gimp-image-window-quick-mask-button.html) describes the animated boundary; its [image-window preferences](https://docs.gimp.org/3.0/en/gimp-prefs-image-window.html) expose marching-ants speed. GIMP uses Ctrl for subtraction, unlike the Photoshop/Krita-style Alt in this demo.

There are no application variants. The verified differences in tool shortcuts and mask display do not warrant duplicating this shared border demonstration. Shift and Alt also choose an ellipse in this small demo, so the story needs no tool palette. That tool-switch shortcut is a demo convenience, not native behavior.

The cited manuals do not establish exact dash lengths, zoom behavior, animation timing, hidden-tab suspension or reduced-motion integration in all three applications. The 4 px dashes, 800 ms cycle, constant screen size through zoom, hidden-tab pause and reduced-motion pause are explicit implementation choices here. They must not be presented as verified native defaults.

## Drawing the border

`Ants` draws two unfilled SVG paths on the same geometry. Both use `stroke-dasharray: 4px 4px`; the white path starts one dash ahead of the dark path. Two linear CSS animations advance both offsets by 8 px per 800 ms. `vector-effect: non-scaling-stroke` keeps the stroke, dash lengths and dash phase in screen coordinates even when the SVG selection group scales. The background picture scales about the same center.

`selection.ts` rasterizes rectangle and ellipse operations to a 200 by 200 binary mask over a 100-unit document. Boundary tracing joins exposed cell edges into closed rings, including inner holes and disconnected components. This deliberately small mask approximates curved edges at half a document unit. A production image editor should contour its full-resolution selection mask and preserve fractional pixel coverage; a marching-ants border cannot show feathering or all partially selected pixels.

The same overlay is reused by the polygonal lasso in `path-draft`. SVG handles this overlay directly; the neutral CSS picture has no source GPU renderer to reproduce.

## Lifetime and access

CSS animation disappears on unmount. An owned Solid Primitives listener pauses it when `document.hidden` changes and is removed on disposal. A media query pauses it for `prefers-reduced-motion`, leaving a static complementary border.

Pointer tracking follows only the id that started the drag. Pointer cancellation discards the pending operation. The drawing area has a focus ring and accessible instructions. Escape clears, plus and minus zoom, and the wheel zooms between 1× and 2×. Pointer geometry entry is still required. A production editor should expose keyboard selection tools and a textual selection summary. The feature page shows the instructions; `data-hint` hides them in the tile and storyboard.
