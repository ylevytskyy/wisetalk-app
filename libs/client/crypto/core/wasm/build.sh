#!/usr/bin/env bash
# Builds the wasm-bindgen wrapper and emits the web artifacts into ../../src/generated/
# (gitignored). Needs: rustup target wasm32-unknown-unknown and wasm-bindgen-cli 0.2.129
#   (cargo install wasm-bindgen-cli --version 0.2.129 --locked).
#
# Two patches the browser build needs, both resolved here:
#  - getrandom: the crate depends on getrandom 0.2 with its `js` feature for wasm32-unknown-unknown
#    (core/Cargo.toml) and on openmls's `js` feature for getrandom 0.4 (the `js` cargo feature).
#  - import.meta: Metro cannot parse `import.meta`; the generated glue is rewritten and the wasm
#    bytes are always passed to init() explicitly, as base64 inlined in a JS module.
set -euo pipefail
source "$HOME/.cargo/env" 2>/dev/null || true
cd "$(dirname "$0")"
GEN=../../src/generated
[[ "$(wasm-bindgen -V)" == "wasm-bindgen 0.2.129" ]] || { echo "need wasm-bindgen-cli 0.2.129"; exit 1; }
cargo build --release --locked --target wasm32-unknown-unknown
rm -rf pkg "$GEN"
wasm-bindgen --target web --out-dir pkg --out-name wt_crypto target/wasm32-unknown-unknown/release/wt_crypto_wasm.wasm
mkdir -p "$GEN"
sed 's#import\.meta\.url#"file:///"#' pkg/wt_crypto.js > "$GEN/wt_crypto.js"
if grep -q 'import\.meta' "$GEN/wt_crypto.js"; then echo "import.meta left in glue"; exit 1; fi
cp pkg/wt_crypto.d.ts "$GEN/"
echo 'declare const b64: string; export default b64;' > "$GEN/wt_crypto_wasm_b64.d.ts"
{ printf 'export default "'; base64 < pkg/wt_crypto_bg.wasm | tr -d '\n'; printf '";\n'; } > "$GEN/wt_crypto_wasm_b64.js"
echo "wasm raw bytes: $(wc -c < pkg/wt_crypto_bg.wasm)  gzip -9: $(gzip -9 -c pkg/wt_crypto_bg.wasm | wc -c)"
