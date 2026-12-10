#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
cargo build --locked --release -p diff-wasm --target wasm32-unknown-unknown
mkdir -p target/probe-web
wasm-bindgen --target web --out-dir target/probe-web/pkg \
  target/wasm32-unknown-unknown/release/diff_wasm.wasm
cp crates/diff-wasm/probe/{index.html,probe.mjs,run.mjs,worker.mjs} target/probe-web/
