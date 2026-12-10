#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
cargo build --locked --release -p diff-wasm --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir target/web-wasm \
  target/wasm32-unknown-unknown/release/diff_wasm.wasm
