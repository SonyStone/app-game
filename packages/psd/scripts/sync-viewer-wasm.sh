#!/bin/sh
# Copies the viewer module built by psd-wasm/scripts/build.sh (pkg-viewer/: the codec with document
# handles, compositing and comparisons) into wasm-viewer/ and records hashes. The flat codec in wasm/ is synced
# separately by sync-wasm.sh, so Paint's PSD import keeps its small module.
set -e
cd "$(dirname "$0")/.."
source=../../psd-wasm/pkg-viewer
mkdir -p wasm-viewer
for file in psd_viewer_wasm.js psd_viewer_wasm.d.ts psd_viewer_wasm_bg.wasm psd_viewer_wasm_bg.wasm.d.ts; do
  cp "$source/$file" wasm-viewer/
done
(cd wasm-viewer && shasum -a 256 psd_viewer_wasm* > manifest.sha256)
cat wasm-viewer/manifest.sha256
