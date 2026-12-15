# Navigation puck

A navigation puck puts relative camera controls under the pointer. Its centre pans, its lower segment zooms and its outer ring rotates. It is useful with a pen because the user can navigate without reaching for a keyboard or making a multi-finger gesture. Autodesk's SteeringWheels and Blender's viewport navigation gizmos are related names, though their layouts and 3D actions differ.

## Interactions

Move over the canvas and hold Space for a held puck, or press V for one operation. Right click also opens a one-shot puck. Drag the centre to pan; drag the lower segment up to zoom in or down to zoom out. Drag the outer ring around the viewport centre to rotate. Shift snaps the absolute angle to 15° increments. The document follows input immediately, with no easing or inertia.

The puck hides during a drag. One-shot invocation closes on release. Held and pinned invocations move to the release point, clamped so the controls stay inside the viewport. Releasing Space during a drag lets that operation finish before closing.

A hovering pen's side button can pin the puck. Press it again, press outside the puck or press Escape to close. Android Chrome may report that button only as a change in `buttons` during hover movement. A barrel press reported as a normal secondary pointer press instead follows the right-click one-shot path. Tap Navigate to open a one-shot puck with touch, then drag any zone.

Right-drag is another route: after 30 px travel, the pictured hit zone chooses an operation, and subsequent motion applies it. The centre has a 12 px selection dead zone. Direct presses on the controls do not wait for that threshold. Escape, window blur, resize, pointer cancellation and lost capture end navigation, keeping camera changes already applied.

## How to build it

Use `@app-game/navigation-puck` directly. `createNavigationPuck` owns gesture accumulation, invocation state, clamping and hit testing. `NavigationPuck` renders the zones, captures the operating pointer and supplies keyboard nudges. `attachNavigationPuck` owns input arbitration and returns a disposer. Attach it after mounting and return that disposer from `onSettled`.

Supply viewport bounds and points in client CSS pixels. The camera adapter preserves the world point under `transform.from` while applying incremental scale and clockwise rotation, then moves that point to `transform.to`. Zoom and rotation use the viewport centre as their pivot. This demo clamps scale to 20–500%. The package also supports a 3D layout with Orbit; this example stays in 2D.

The demo draws an illustrated white artboard with TypeGPU, plus a readout and non-interactive story markers. The camera passed to the GPU is the same translation, scale and rotation accumulated by the puck adapter. Scoped CSS contains the package's full-window overlay inside this preview and converts its client-space placement to local positioning. Its input readiness is restricted to the hovered or focused preview so keyboard invocation does not open every gallery tile. No controller or input code is copied. A local guard ignores malformed capture-loss events without a pointer ID because the shared story runner currently emits them as MouseEvents. Real pointer cancellation still reaches the package. Paint and Grease Pencil use the same package with their own camera adapters.

For an action ring, pass a `PuckPicker` to the input binding and render controls as puck children. Set `reach` to include those controls when clamping. See the marking-menu entry for that ring's discrete command interaction.

## Accessibility

Focus the canvas and press V or hold Space to invoke. Tab to Pan, Zoom or Rotate and use the arrow keys to nudge that action. The package supplies labelled buttons and visible focus outlines. Escape closes and restores canvas focus. The readout is deliberately not a live region because continuous drag updates would flood announcements. Keyboard nudges provide a path that does not require dragging; the Navigate launcher also provides touch invocation.

The preview hides instructions and status text. Icon buttons retain accessible names on the interactive page.
