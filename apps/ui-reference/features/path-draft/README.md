# Click-to-draw polygon

Click corners while the pointer previews the final closed polygon. The last corner connects to the pointer, the pointer connects back to the first corner, and a faint fill shows the enclosed area. The scene is a neutral picture with light and dark regions, drawn with CSS rather than a source application's GPU scene.

## Polygonal lasso

The first variant produces a selection over existing pixels. Closing removes the draft fill and handles and displays black and white marching ants. Starting another draft preserves the previous selection until a valid replacement is committed. Escape cancels that draft without deleting the previous selection.

The [Photoshop Polygonal Lasso manual](https://helpx.adobe.com/photoshop/desktop/make-selections/freehand-selections/draw-straight-edged-segments-of-a-selection-border.html) specifies first-corner closure, double-click closure away from the start, Ctrl-click on Windows or Command-click on macOS, and Delete to undo the last segment. The demo follows those commands. Its 12 CSS pixel closing target and double-click thresholds of less than 350 ms and 6 CSS pixels are demo choices, not documented Photoshop constants.

Enter finishes the placed corners, Backspace aliases Delete, and Escape cancels. These are explicit demo conveniences. Adobe's current Polygonal Lasso page does not document Enter or Escape. It also does not establish an always-visible closing edge or faint filled preview; those are the requested preview enhancements here, not claims about Photoshop's native rendering. The pointer remains tentative until clicked. Enter and right-click finish the placed corners, while a double-click includes its first press as the last corner.

The [GIMP Free Selection manual](https://docs.gimp.org/3.0/en/gimp-tool-free-select.html) specifies first-point or double-click closure, Backspace to remove a segment, and Escape to cancel. Its closed polygon remains a preliminary selection with editable points until Enter or a double-click inside validates it. This demo commits immediately, following Photoshop rather than GIMP's extra validation stage.

The [Krita Polygonal Selection manual](https://docs.krita.org/en/reference_manual/tools/polygonal_select.html) specifies first-point or double-click finish. Right-click undoes the latest point during a draft. That differs from this demo's Delete and Backspace undo. The cited page does not specify Enter, Escape, or a filled closing preview.

## Polygon tool

The second variant creates filled shape objects with solid outlines, rather than selections. Each finished object persists when another is created. It uses the [QGIS digitizing manual's](https://docs.qgis.org/3.40/en/docs/user_manual/working_with_vector/editing_geometry_attributes.html#adding-features) filled rubber-band preview and right-click finish. QGIS documents configurable rubber-band fill opacity. First-corner, double-click and Enter finishes remain conveniences from the existing Tanki-style draft; this is not a full QGIS tool or attribute-entry workflow.

## Implementation and access

`createPolygonDraft` owns document-space corners and the tentative pointer endpoint. The demo derives the closing edge and preview polygon from those values; no second state needs synchronization. `onFinish` receives at least three corners without a repeated first point. Fewer than three corners discard the draft. Undo, cancel and finish clear click history. The factory owns no listeners or timers.

The focusable drawing area scopes editing keys to the current draft. Its accessible name and visible focus ring expose the commands, and a live status reports the corner count. Touch and non-hovering pens can place corners but cannot preview between contacts. A keyboard-only editor would also need coordinate entry. The gallery and storyboards hide instructions, status and Clear through `data-hint`; there is no title or decorative chrome.

The shared `marching-ants/Ants` overlay uses 4 px complementary dashes and an 800 ms linear cycle. It pauses when the document is hidden or reduced motion is requested, with listeners removed on disposal. These browser policies are demo accessibility and resource choices, not verified native application defaults.
