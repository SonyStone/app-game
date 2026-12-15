# Drag-to-adjust brush HUD

A modifier drag changes brush settings directly on the canvas. A preview stays at the initial contact, showing the brush footprint and numeric values while the pointer moves away. This entry follows Paint's Ctrl+Alt primary-button gesture; Cmd+Option also works. Photoshop's Alt+right-drag is an alias for the interaction, not the button binding used here.

## Interactions

Hold Ctrl+Alt, then press and drag with a mouse or pen. Both axes remain active throughout the gesture, with no threshold or dominant-axis lock. Moving right doubles size every 120 CSS pixels; moving left halves it. Moving up increases opacity, and moving down decreases it, across the full zero-to-one range in 250 CSS pixels. Size rounds to whole pixels and opacity to hundredths.

Each move uses the original values and displacement from the contact point. Returning to that anchor restores both values, including after hitting a clamp. The demo bounds size to 1–256 px and opacity to 1–100%. Its preview diameter stops at 160 px so the label stays readable; the number still reports the actual size.

Pointer release, pointer cancellation, lost capture and window blur hide the HUD and keep the latest values. Releasing Ctrl or Alt during contact does not end adjustment. Escape does not cancel or restore values. Unmount releases capture. Paint's input detachment also calls the adjustment's end handler.

Touch without a keyboard cannot invoke this shortcut. Paint offers other routes such as the [preset grid](/ui-reference/preset-grid) and [scrubbable number fields](/ui-reference/scrub-number). This demo supplies ordinary size and opacity sliders that work with touch, mouse, pen and keyboard.

## How to build it

`createDragAdjust({ axes, scale, onChange })` snapshots two axis values on `begin(point, pointerId)`. Each axis provides a value accessor, bounds and rounding step. Each scale provides a linear or exponential mapping and signed pixels per unit or doubling. A negative vertical scale makes upwards motion increase the value. Configure finite nonzero pixel scales, ordered bounds, positive steps and positive initial exponential values. Original values should already be in range and on the rounding grid to restore exactly.

`move` computes both outputs from the snapshot, rounds and clamps them, then calls `onChange`. The reactive `anchor` exists only during contact. `end(pointerId)` hides it without reverting values. Foreign pointer ids and competing starts are ignored. The caller chooses modifier bindings, pointer capture, interruption policy and presentation. The demo uses Solid Primitives for its owned blur listener and local pointer capture for movement outside the canvas.

The extraction removes Paint's brush and tool dependencies. Paint obtains its size maximum from `maxBrushSize`, whereas the copyable helper takes per-axis bounds. It retains the 120 px exponential size mapping, 250 px linear opacity mapping and both-axis behavior. Paint's HUD uses brush colour, document zoom and a 600 px preview cap; this demo uses blue ink, zoom one and a 160 px preview cap. No animation interpolates drag values.

## Accessibility

The canvas is focusable and names the shortcut, but this gesture requires a pointer. Labelled native sliders provide keyboard and touch alternatives, including arrow-key adjustment with current values exposed by the inputs. Focus indicators remain visible. The HUD is decorative and hidden from assistive technology so every pointer move does not create an announcement. Keep persistent accessible brush controls in a production editor.

The gallery and storyboards hide instructions, reset controls and status text. The feature page keeps them for manual use. The painting uses the shared TypeGPU paper renderer with spaced, pressure-scaled elliptical dabs; the widget and its hit targets remain DOM/SVG.
