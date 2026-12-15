---
name: paint-qa
description: Verify Paint changes in the running editor. Use for UI and interaction checks, recorded pen input, brush timing, pixel comparisons, layer history, persistence and GPU regressions.
---

# Paint QA

Use the current worktree's Paint DevTools MCP. If the available tools point at another checkout or predate edits, start `node apps/paint/scripts/paint-devtools-mcp.mjs` from this worktree and use its stdio JSON-RPC tools. A server started by `paint_launch` has no file watcher. Close and relaunch it after edits, or use this worktree's Vite URL for live updates.

1. Reproduce the affected scenario. Keep the failing input, screenshot or measurable baseline before making the fix. For bugs add a regression test that fails on the old behavior when practical.
2. Use `paint_launch` for fresh browser storage and pass its `sessionId` throughout. Drawing and loading files autosave. Benchmarking replaces redo history. Reserve both for disposable drawings. Close your own `launchId` with `paint_close` even on failure.
3. Exercise the relevant checks below and an adjacent interaction. Wait for `paint_wait_settled` before reading pixels or reloading. Check `paint_trace` for page, worker, ingress and WebGPU diagnostics. For a stuck tab request `breadcrumbsOnly`. Inspect failure traces and the Playwright black box.
4. Run the relevant tests from `apps/paint`. Use `pnpm verify --affected --tier fast,e2e --list` to see coverage. Run focused specs with `pnpm test:e2e <spec>`. After fixes repeat the failed scenario and report evidence, environment and remaining gaps.

## Pick checks by behavior

- **UI and UX** — Operate the visible controls with Playwright. Inspect full-page screenshots at desktop and tablet sizes, including open overlays. Check clipping, hit targets, focus, dismissal and the next action. `paint_screenshot` captures drawing pixels only. Use `paint_ui_state` and `paint_ui_hit_test` to diagnose layering.
- **Layers and persistence** — Compare composed and affected layer or mask pixels before and after the edit. Undo to the original document hash, redo to the edited hash, wait for persistence, reload and verify pixels and camera. Exercise `lego-vertical-slice.spec.ts` for mask and history changes.
- **Renderer** — Exercise worker and main-thread paths. Check the composed result and visible presentation. Run the affected real-GPU checks with `pnpm verify --tier gpu --affected`. If a changed image is intentional, inspect the diff before accepting it.
- **Pen or brush** — Follow the replay procedure below. Use the whole-session recording when the bug depends on palm contacts, focus, UI actions or tool changes.

## Replay a brush workload

1. Call `paint_pen_library` without arguments, then with a returned `recordingId`. Select a complete contact by one-based `index`. Prefer a long take with raw updates and coalesced samples. `fixture:pen-mask` is a short portable smoke test when local takes are absent.
2. Select the affected preset and size and confirm them in `paint_state`. Use a transparent test drawing for geometry comparisons. Pass `{"source":{"recordingId":"fixture:pen-mask","index":1}}` to `paint_pen_replay` to exercise canvas input. For another shape, pass a dense source to `paint_pen_generate` with e.g. `shape: "hatch", speed: 2`. Reuse the returned `source` for every comparison. Also exercise the original stroke, rapid reversals and a large brush where relevant.
3. Call `paint_brush_benchmark` on the same starting document before and after the change. Match input hash, brush settings, camera, canvas, DPR, engine mode and device. Check `passed`, failures, per-run p95 and max input ages, frame cost and over-budget counts. Supply known limits with `maxInputP95Ms` and `maxFrameP95Ms`. Without limits, compare to the measured baseline. Repeat noisy results. Input age ends at GPU completion notification. Label desktop results separately from physical tablet measurements.
4. Check `identicalHashes` separately from timing. Compare both benchmarks' `capture.path` files with `paint_stroke_compare` as `expectedPath` and `actualPath`. Keep the reference outside test output that the next test run may clear. Inspect mismatched pixels and the diff PNG for gaps, displacement and thickness changes. Cross sections combine all marks on a scanline. For textured or randomized brushes, check repeated output and inspect the images before attributing differences to a regression.
