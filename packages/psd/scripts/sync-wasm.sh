#!/bin/sh
# Copies the Rust/WASM codec built by psd-wasm/scripts/build.sh into wasm/ and records hashes.
set -e
cd "$(dirname "$0")/.."
source=../../psd-wasm/pkg
for file in psd_codec_wasm.js psd_codec_wasm.d.ts psd_codec_wasm_bg.wasm psd_codec_wasm_bg.wasm.d.ts; do
  cp "$source/$file" wasm/
done
(cd wasm && shasum -a 256 psd_codec_wasm* > manifest.sha256)
cat wasm/manifest.sha256
