# Paint

Paint Studio is an infinite-canvas drawing app built with Solid 2 and TypeGPU/WebGPU. The drawing engine runs in a Web Worker with an OffscreenCanvas by default, or on the main thread with the page's canvas. Drawings are sparse 256×256 raster tiles with layers, undo/redo and selections (lasso, polygon, rectangle, ellipse, magic wand; feathered, inverted, combined), saved automatically to IndexedDB and exported as `.paint` files or layered PSDs. Brushes include the soft round brush, eraser and sampled or generated ABR presets; the view supports pan, zoom, rotation, mirroring and paint symmetry. Unsupported browsers (no WebGPU) display an error.

## Running and integration

This workspace app opens LEGO on its main page and at `/paint` and `/paint/lego` in the web playground. Experimental shells (Classic, Procreate, Infinite Painter, Puck, Desktop, Zen, Command), feature demos, the component canvas and mockups live in `apps/paint-lab` (`@app-game/paint-lab`, port 3031, `variants.html#<id>`); `/paint/variants` lists them in the playground via `@app-game/paint-lab/variants`. Browser storage belongs to an origin, so a drawing saved on the playground port stays there; use **File → Save drawing** and **Open drawing** to move it as a `.paint` file.

From the repository root:

```sh
pnpm --filter @app-game/paint dev           # http://localhost:3030
pnpm --filter @app-game/paint typecheck
pnpm --filter @app-game/paint test          # feature tests: engine connection, panels, dialogs, input, PWA
pnpm --filter @app-game/paint test:browser  # every real-GPU verification in headless Chromium with WebGPU
pnpm --filter @app-game/paint test:lego     # LEGO editor browser regression
pnpm --filter @app-game/paint build         # apps/paint/dist
pnpm --filter @app-game/paint preview       # http://localhost:4030
pnpm --filter @app-game/paint-lab dev       # http://localhost:3031/variants.html
pnpm --filter @app-game/paint-lab test:ui   # Classic editor UI smoke test
pnpm --filter @app-game/paint-lab test:safari # smoke test in the real Safari (WebKit's Metal WebGPU)
```

`src/main.tsx` mounts `PaintApp`, the standalone shell that adds PWA installation and build identity to LEGO’s File menu. Importing the editor elsewhere never registers a service worker. Test harnesses are not exported. `tests/browser/harness.html` runs them for `test:browser`; the manual GPU QA page `apps/web/paint-studio-qa.html` (served by `pnpm dev` at the repository root, http://localhost:3120/paint-studio-qa.html) imports the same functions and adds the benchmarks.

`pnpm --filter @app-game/paint test:e2e` runs Playwright in a detached process group. The launcher starts with a 30-minute deadline. The default reporter replaces it with two minutes at suite startup, then the test timeout plus 30 seconds while a test runs, and 30 seconds after each test ends. A zero test timeout disables that test's deadline. Interactive runs disable these timers. If the launcher exits, the runner stops its process group when its IPC connection closes.

## Paint DevTools MCP

Start the stdio MCP from the target worktree with `node apps/paint/scripts/paint-devtools-mcp.mjs`. It discovers live servers through the worktree's private credential files. If several servers match, call `paint_launch` with an origin, for example `{"url":"http://localhost:3030"}`. Later calls use the server of the most recent successful launch that is still open. To pin the connection at startup, pass `--url http://localhost:3030` or set `PAINT_DEVTOOLS_URL`. Only `--url` enables the `PAINT_DEVTOOLS_TOKEN` override.

`paint_launch` opens headless Chrome. Use `headed: true` to show its window and `path` for an editor route or query. If discovery finds no server, the launch starts Vite on a free loopback port with HMR and file watching disabled. Restart that Vite server to pick up edits. Use the regular dev server for live updates and `/__performance` reports.

Use the returned `sessionId` for editor tools and `paint_close {"launchId":"…"}` to close Chrome. Closing the MCP also releases its launches. A Vite server started by a launch stays up until the owner's Chrome and all attached MCP launches have closed. Each MCP accepts its own launch IDs, including repeats. Set `cdp: true` only when a client needs Chrome's debugging endpoints. The standalone `paint:session` CLI enables CDP by default.

Allow three minutes for startup, plus 15 seconds for the host's exit report. Other MCP calls can run during startup. An MCP client can cancel a pending launch with `notifications/cancelled` and its request ID.

## Feature structure

```text
src/
  features/
    engine/        Engine connections: worker and main-thread transports, mode switch, reply correlation, Studio recipe
    canvas/        Drawing canvas keyed on the execution mode, with its connection and input; brush cursor, wireframe
    camera/        Camera state and view commands, stage size, navigation puck adapter
    selection/     Selection tools and their engine edit, pixel commands, on-canvas outline, edit gate, selection bars
    symmetry/      Document paint symmetry: settings, guide and panel
    layers/        Layer list, blending and ordering, image placement, Erase to History source
    fill/          Bucket fill: engine edit, settings and canvas contact, fill panel
    gradient/      Gradient tool: engine edit, drag with preview, settings panel
    frames/        Frames: named rectangles saved with the document, their chooser, guides, PNG export and links
    brush/         Tool choice and brush settings, Mixer Brush commands, brush and color panels
    brush-library/ Brush presets: built-in and user presets, IndexedDB storage, resource uploads to the engine
    abr/           Embedded ABR viewer and import of its presets into the brush library
    developer/     Developer switches and dialog
    performance/   Live frame-cost panel, `window.paintPerformance` reports and the dev-server responder
    color-wheel/   Perceptual OKLCH color wheel with harmonies and gamut masks, offered by the Color panel
    radial-menu/   Quick actions around the navigation puck, chosen by press or barrel-button marking drag
    recording/     Input recording for bug reports: recorder, floating controls, recording format
    pwa/           Standalone shell: install prompt, offline status, build identity
  shared/
    errors.ts      PaintError contract (engine, brush, fullscreen and install kinds)
    downloadBlob.ts
    ui/            Sketch line icons
  main.tsx         Standalone entry
tests/
  browser/         Worker and main-thread harnesses, harness page, the test:browser runner and the test:lego checks
  gpu/             Real-GPU renderer checks
  waits.ts         The only waiting primitives harnesses use (events first, bounded polls last)
  performance/     Device brush benchmark (scripts/brush-performance.mjs)
docs/refs/         Visual references (blending modes cheat sheet)
performance/       Accepted tablet brush baselines
```

Unit tests live beside the feature they exercise and cover only app code. Runtime, document, storage and renderer tests live in `@app-game/paint-core` (with shared renderer/storage doubles in `packages/paint-core/tests/fixtures`), ABR preset and GPU planning tests in `@app-game/abr-paint`, and preset sampling tests in `@app-game/abr-brush`. Real Adobe brush packs are downloaded once into `.tmp/adobe-brushes`, pinned by SHA-256 in `scripts/adobe-brush-fixtures.json`.

- Start with `features/session/createPaintSession.ts`. It creates the engine, camera, tools, selection, symmetry, preset uploads and the other feature controllers once, wired to each other, without any layout. LEGO (`variants/lego/LegoStudio.tsx`) is the production editor in this app; experimental shells (Classic in `apps/paint-lab/src/variants/studio/PaintStudio.tsx`, Procreate, Infinite Painter, Puck, Desktop, Zen and Command) and feature demos live in `apps/paint-lab` and are registered in `apps/paint-lab/src/variants/index.ts`, opening at `/paint/<id>` in the playground and `/variants.html#<id>` on the Paint Lab dev server. Variants share the saved drawing. Behavior that does not depend on the layout belongs to the session, so every variant has it without code of its own: palm rejection, pen hover detection with the move to a new tab when Chrome loses it, the storage lock and the notices (`SessionNotices`), and the floating windows `PaintEditor` shows over the variant (`SessionWindows`: the mixing palette from `features/mixing-palette`, the Pen window with palm rejection settings and the local undo's settings while that tool is active), which a variant only opens through `session.windows` or, for the local undo, `session.chooseLocalUndo`. `apps/paint-lab/src/variants/variants.test.tsx` mounts every registered variant and demo and checks them. Variants used with a keyboard (Desktop, Command) add the type-ahead from Paint Lab's `features/commands` (`createTypeAhead`, `TypeAhead`): a shortcut key does what it did and a strip by the pointer offers what goes with it (`keyContexts.ts`); Space, a digit after a brush key or a letter that is no shortcut types a command there, and Escape takes back what the keys changed (`session.rememberTools`). It must be created before the variant's own key listeners; `apps/paint-lab/src/variants/typeAhead.test.tsx` checks it in both.
- `features/engine` owns the drawing engine. `createPaintEngine` opens one connection per mounted canvas and reports document state, save state, metrics and the view stored with a document. The canvas is keyed on `engine.session()`, so switching between worker and main thread checkpoints the document and renderer tools, disposes the engine and replaces only the canvas; brush, symmetry, panels and developer switches stay mounted. `openPaintTransport` starts the worker with `openWorker` from `@app-game/solid-gpu/worker` and transfers an OffscreenCanvas; `openLocalEngine` loads the same recipe on the main thread. Disconnecting sends `dispose`, which saves the document and closes storage before the transport is closed. `createEngineRpc` correlates every engine request (brush-resource uploads, brush commands, edits, exports, imports, live reads, debug probes) with its reply by `requestId`, tracks busy state per request kind, and times out waiting callers without posting duplicate resources.
- UI state lives outside the engine. Developer switches, the camera and the selection gesture in progress reach the engine through effects gated on readiness, so a replacement engine receives them when it becomes ready. The camera and symmetry reset from `engine.restored()` when a document is loaded, imported or replaced. A write becomes visible to every reader, `latest()` included, only at the next flush; state that commands must see as written earlier in the same event (busy flags, the stroke in progress, the selected preset) lives in `createTransactionalStore` (`src/shared`), whose `read` and `peek` return staged writes.
- `features/canvas`, `camera`, `selection`, `symmetry`, `layers`, `fill`, `brush`, `abr` and `developer` each provide a factory for their state and components for their UI. `features/operators/createPaintShortcuts.ts` is the single keyboard handler.
- Expected failures are `PaintError` values (`src/shared/errors.ts`) returned as `neverthrow` results. Renderer failures reuse `GpuError`, and cancelled work `AbortedError`, from `@app-game/solid-gpu/errors`. A paused renderer offers **Restore renderer**; a busy editor asks the user to retry.

Each feature folder's `index.ts` lists its public API; the layout imports from the folder, while files inside a feature import each other directly. The drawing runtime (document, tiles, storage, GPU renderer, input and stroke processing) is `@app-game/paint-core`; ABR brush engines are `@app-game/abr-paint`; the navigation puck is `@app-game/navigation-puck`. Older playground drawing experiments remain in `packages/paint-examples` (`@app-game/paint-examples`).

## Composing the editor

```tsx
const session = createPaintSession({ panel });
session.createShortcuts({ closePanel });

<PaintEditor session={session} class={styles.studio}>
  <PaintStage session={session} input={{ puckPicker: radial.picker }}>
    <StageGuides session={session} />
    <StageOverlays session={session} />
  </PaintStage>
  <div class={styles.ui}>
    <SessionNotices session={session} />
    {/* the variant's own controls */}
  </div>
</PaintEditor>
```

The canvas connects the engine and attaches input from an owned effect once its element exists, and disconnects on cleanup. Side panels are a table of titles rendered through `<Switch>`; each panel receives plain values, for example `<LayersPanel state={engine.state()} ready={ready()} onAction={(action) => edit({ type: 'layer', action })} />`.

## Performance monitor

Open it with `?performance` or **Developer → Performance monitor**. The panel over the stage shows the engine's per-frame CPU submission time and wait for submitted GPU work (paint-core `frame` events), the frame rate and the 60 Hz budget. Scripts can call `window.paintPerformance.report({ samples: true })` or `reset()`. During `pnpm --filter @app-game/paint dev`, `GET /__performance[?samples]` collects reports from every open tab and `POST /__performance/reset` clears them. Device timing baselines are separate: see [Brush performance regression checks](performance/README.md).

## Input recordings

To report a bug that depends on real pen, touch or palm input, open **Developer → Record input…** on the dev server, reproduce the bug, press **Stop** and describe what went wrong. The recorder saves `recordings/<id>/` in this app (ignored by Git):

- `recording.json`: pointer, pen and touch events with their coalesced samples, keys, wheel, viewport and focus changes, the document commands the editor sent and changes of editor state such as the tool, camera and selection (format in `src/features/recording/inputRecording.ts`);
- `start.paint`: the drawing when the recording started, which **Drawing menu → Open drawing** loads;
- `start.png` and `end.png`: the presented view at the start and at the end.

`node scripts/recording-timeline.mjs recordings/<id>` prints the recording as a timeline: one line per contact, capture, key, command and state change, with the moves of each pointer merged into one line. `--from` and `--to` limit it to seconds since the start; `--events` prints the raw events in that range as JSON lines. Every dev server that serves the editor (this app's, Paint Lab's and the playground's that `pnpm dev:tablet` runs) receives the files at `PUT /__recordings/<id>/<file>` through the shared `@app-game/vite-plugin-paint-recordings` plugin; production builds have no recorder.

## Install and offline use

PWA support is enabled in production builds. Run `pnpm --filter @app-game/paint build`, then `pnpm --filter @app-game/paint preview` and open http://localhost:4030. Use **File → Install Paint** when offered, or the browser's installation menu. On iPad/iPhone, use Safari's **Share → Add to Home Screen**; the File menu suggests it in a Safari tab, because Safari may erase a site's storage after seven days without a visit while a Home Screen app keeps it. The Home Screen app has its own storage, so move drawings into it as `.paint` files.

`test:safari` needs **Safari Settings → Developer → Allow remote automation** (the Developer tab appears after **Advanced → Show features for web developers**). Safari 26 enables WebGPU by default only on macOS 26; on earlier macOS turn on **Develop → Feature Flags → WebGPU**, or set `SAFARIDRIVER` to Safari Technology Preview's `Contents/MacOS/safaridriver`. Playwright's WebKit has no WebGPU, so it cannot replace this run. iPad Safari needs WebGPU, which ships in iPadOS 26; earlier versions show an unsupported-browser notice. The iPadOS Simulator exposes `navigator.gpu` but never returns an adapter, so it shows that notice too; it is still useful for iPad Safari layout and file handling.

To try the dev server on a real iPad, open it over HTTPS: WebGPU, `getCoalescedEvents` and the service worker need a secure context, and `http://<LAN IP>` is not one. A tunnel with a trusted certificate needs no setup on the iPad, for example `cloudflared tunnel --url http://localhost:3030` (add the printed host to Vite's `server.allowedHosts`). Debug the page from the Mac with Safari → Develop → *iPad name* after enabling Settings → Apps → Safari → Advanced → Web Inspector on the iPad.

For deployment, serve `dist` at the root of an HTTPS origin. Plain HTTP on a LAN IP does not enable the service worker; use HTTPS when testing from a tablet. Serve `sw.js`, `index.html` and `manifest.webmanifest` with revalidation rather than a long immutable cache lifetime. Hashed `assets/` files can use immutable caching.

The File menu shows **Ready to work offline** after the editor has been cached. The precache includes the lazy editor modules, the drawing worker, icons and color-management WASM; ABR parser runtimes are cached after their first use. Drawings persist in IndexedDB.

New versions use the [Vite PWA waiting-worker strategy](https://vite-pwa-org.netlify.app/guide/prompt-for-update). Paint never calls `skipWaiting` or reloads the page for an update. After the menu reports an update, or after redeploying, finish saving and close every Paint window before reopening. Installation and offline caching apply only to the standalone app, not the playground route. Vite development mode does not install a service worker.

## Documentation

- [Brush performance regression checks](performance/README.md): adaptive LOD contracts, CI checks and the Wacom baseline.
