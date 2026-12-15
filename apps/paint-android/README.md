# Paint for Android

An offline standalone Android app bundling the Paint web build inside a fullscreen system WebView for drawing on
tablets without the browser or an internet connection.

- The production `apps/paint/dist` bundle is packaged into APK assets and served locally at
  `https://appassets.androidplatform.net/index.html` via `WebViewAssetLoader` (HTTPS secure context, so WebGPU,
  Web Workers, WASM, IndexedDB and `ShellBridge` all run offline).
- System bars stay hidden (immersive sticky): an edge swipe first only shows them, so a stroke near the bottom edge
  does not go home.
- Android's back gesture is kept off a 200 dp band of each side edge that follows the hovering pen (Android's limit
  per edge). The page can name its own ranges with `setGestureExclusion`.
- Back goes to the page first, which closes an open popover, panel or sheet; when nothing was open the shell asks
  "Exit Paint?".
- Pen hover goes from Android to the page over the bridge as well, and Paint replays it whenever Chromium has
  stopped reporting it (crbug 573236768), so palm rejection keeps working without a fresh tab.
- Files the page saves (Export PNG and every other download, which a WebView cannot do) are streamed to the shell in
  chunks and land in Downloads/Paint.

```sh
pnpm build:android
adb install -r apps/paint-android/build/outputs/apk/debug/paint-android-debug.apk
adb shell am start -n dev.appgame.paint/.MainActivity
adb logcat -s PaintShell
```

By default the app opens the bundled offline editor (`https://appassets.androidplatform.net/index.html`). Pass
`--es url URL` to override for one launch — for a local dev server, `adb reverse tcp:PORT tcp:PORT` and pass
`--es url http://localhost:PORT/`; the bridge allows `localhost` and `127.0.0.1` on the port of each URL loaded this
way. Pages can be inspected from `chrome://inspect` (or
`adb forward tcp:9333 localabstract:webview_devtools_remote_$(adb shell pidof dev.appgame.paint)`).

The bridge contract is documented in `ShellBridge.kt` and, for the page, in Paint's
`src/features/native-shell/shellClient.ts`. Adding a native function means one `bridge.command` in `MainActivity.kt`
and its entry in `ShellMethods`.

Needs JDK 17 and the Android SDK (`local.properties` with `sdk.dir`, or `ANDROID_HOME`).
