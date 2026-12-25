# @wisetalk/crypto-native

The Rust crypto core (`../core`) as a React Native module for iOS and Android through
`uniffi-bindgen-react-native` (ubrn) 0.31.0-6. `../src/crypto.native.ts` wraps it into the shared
client-crypto surface; Metro picks that file over `crypto.ts` on native.

- `rust/`: uniffi wrapper crate (`wt-crypto-uniffi`), default features only, no `[patch]`: ship builds link
  the registry openmls 0.9.0. Host tests: `nx run client-crypto:test-rust-native`.
- Generated and committed: `src/generated`, `src/index.ts`, `src/NativeCryptoNative.ts`, `cpp/`, `ios/`,
  `android/` glue, `CryptoNative.podspec`. Not committed: `*.xcframework`, `android/src/main/jniLibs/**/*.a`,
  `rust/target`. Regenerate with `nx run client-crypto:build-native-ios` / `build-native-android`
  (`build-native.sh`: always `--release`, arm64 only).
- Apps consume it as a workspace dependency (`apps/mobile`); autolinking finds it, and
  `nx run mobile:prebuild-check` asserts that. Metro aliases `@wisetalk/crypto-native` to `src/index.ts`.

## Prerelease notes (0.31.0-6, checked against the package's own docs)

- `package.json` needs `repository`, `homepage` and `author`: ubrn and the generated podspec read them.
- `strictByteArrays = true` works when `uniffi.toml` sits in the crate directory (`rust/uniffi.toml`): bytes
  cross as `Uint8Array`, no `ArrayBuffer` wrapping (the M0 spike wrapped them).
- `turboModule.entrypoint: src/index.ts` in `ubrn.config.yaml` keeps the generated entry a `.ts` file.
- Needs `cargo-ndk`, the iOS and Android rustup targets, and `ANDROID_NDK_HOME` (default 27.1.12297006).
- Gradle ignores env vars as task inputs; after changing the build env run
  `rm -rf android/app/build android/app/.cxx android/build/generated` in the app.
- Android emulator: React Native's debug server default is `10.0.2.2:8081`, not `localhost`; `adb reverse` does
  not help. Serve Metro on 8081 or set `debug_http_host`.

## ABIs (R3)

arm64 only: iOS `aarch64-apple-ios` and `-sim`, Android `arm64-v8a`. The gate is the arm64 emulator.
armeabi-v7a, x86 and x86_64 are not built and untested.
