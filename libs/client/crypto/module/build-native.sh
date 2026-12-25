#!/usr/bin/env bash
# Builds the Rust core for one platform and (re)generates the bindings and turbo-module glue:
#   build-native.sh ios       -> WisetalkCryptoNativeFramework.xcframework (aarch64-apple-ios, -sim)
#   build-native.sh android   -> android/src/main/jniLibs/arm64-v8a/libwt_crypto_uniffi.a
# Always a release build with the crate's default features (ship build). Needs rustup targets
# aarch64-apple-ios, aarch64-apple-ios-sim, aarch64-linux-android, cargo-ndk, Xcode, and an
# Android NDK (ANDROID_NDK_HOME, default: $ANDROID_HOME/ndk/27.1.12297006).
# Only arm64 is built (R3 in specs/m3-identity-devices/plan.md); other ABIs are untested.
# After switching build env, Gradle needs: rm -rf android/app/build android/app/.cxx android/build/generated
set -euo pipefail
source "$HOME/.cargo/env" 2>/dev/null || true
cd "$(dirname "$0")"
platform="${1:?usage: build-native.sh ios|android}"
case "$platform" in
  android)
    export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
    export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$ANDROID_HOME/ndk/27.1.12297006}"
    [[ -d "$ANDROID_NDK_HOME" ]] || { echo "no Android NDK at $ANDROID_NDK_HOME"; exit 1; } ;;
  ios) ;;
  *) echo "usage: build-native.sh ios|android"; exit 2 ;;
esac
exec ./node_modules/.bin/ubrn build "$platform" --config ubrn.config.yaml --and-generate --release
