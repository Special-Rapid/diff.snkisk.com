#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

npm ci --prefix cloud --ignore-scripts --no-audit --no-fund
npm ci --prefix web --ignore-scripts --no-audit --no-fund

if [[ "$(uname -sm)" == "Linux x86_64" && "${GITHUB_ACTIONS:-}" == "true" ]]; then
  rustup target add wasm32-unknown-unknown
  archive="$RUNNER_TEMP/wasm-bindgen.tar.gz"
  curl --fail --silent --show-error --location \
    https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-x86_64-unknown-linux-musl.tar.gz \
    --output "$archive"
  printf '%s  %s\n' 9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f "$archive" | sha256sum --check
  tar -xzf "$archive" -C "$RUNNER_TEMP"
  export PATH="$RUNNER_TEMP/wasm-bindgen-0.2.130-x86_64-unknown-linux-musl:$PATH"
fi
[[ "$(wasm-bindgen --version)" == "wasm-bindgen 0.2.130" ]]
bash web/scripts/build-wasm.sh

npm run --prefix web check
npm run --prefix cloud check
