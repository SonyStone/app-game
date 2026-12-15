# Pressure curve editor

A pressure curve maps the raw force reported by a pen to the pressure a brush receives. The horizontal axis is input, the vertical axis is output. The dashed diagonal is an unchanged response. Raising the middle makes a light press produce a fuller stroke; lowering it reserves that output for a firmer press.

## Interactions

Press near the line to add a point, then drag it. Up to eight points fit on the curve. Points stay in input order and output never falls. There are no Bézier handles, which would add small targets on a tablet.

Double-tap an inner point to remove it, or drag it more than 24 screen pixels past the graph and release. A faded point and status message announce removal. Cancellation keeps the point. Endpoints cannot be removed, but move on both axes. Move the first right for a threshold or up for minimum output; move the last left to reach maximum output sooner, or down to cap it.

Draw in the test strip to see the mapped thickness and a live dot on the curve. Its histogram contains actual test samples, initially empty. Pen hardware supplies pressure; mouse and touch use 50%. The preview story also supplies constant 50% pen pressure. The strip retains the most recent stroke and redraws its segments when the curve changes. Reset clears the curve, stroke and histogram.

## How to build it

`createCurvePoints.ts` extracts point insertion, movement and removal from the package's `PressureCurveEditor.tsx`. It reuses the existing pure paint-core pressure model through a repository-relative import, since pressure-calibration does not export a headless point editor. When copying this folder elsewhere, bring that model or provide an equivalent monotone interpolator. Its Steffen slopes keep the curve smooth without overshoot. Outside the endpoint input range, output stays constant.

The model holds the latest curve synchronously for commands issued in one event, and publishes it through a Solid signal. The demo owns pointer identity, double-tap recognition, keyboard input and rendering. Window listeners from Solid Primitives are scoped to the component and filtered by pointer ID. No pointer capture or timers need disposal. Hit targets remain 44 CSS pixels regardless of graph scale. The SVG line scales to its container; the HTML point buttons retain their size.

The guided three-step calibration and device persistence remain in the source package. This example isolates manual curve editing and a small test strip.

## Accessibility

Each point is a native focusable button whose label reports input and output percentages. Arrow keys change either coordinate by 1%, Shift changes it by 10%, and Delete or Backspace removes an inner point. Reset is a native button. Keyboard users can reshape the two existing endpoints; point insertion and drawing require a pointer. The test strip has an accessible label, and the textual readout accompanies the marker and removal state. No animated easing delays feedback.

The gallery and storyboards hide instructions, reset controls and status text. The feature page keeps them for manual use. The painting uses the shared TypeGPU paper renderer with spaced, pressure-scaled elliptical dabs; the widget and its hit targets remain DOM/SVG.
