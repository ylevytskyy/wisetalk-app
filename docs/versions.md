# Pinned versions

Moved from `specs/m0-spikes/plan.md` (checked on npm and crates.io, 2026-10-02). Rows below the M0 block were verified with `npm view` on 2026-10-04 (node v24.13.1, pnpm 11.5.0).

Before installing, re-run `npm view <pkg> version`. If a version has changed, record it here instead of silently taking it.

| Package | Version | License | Used by |
|---|---|---|---|
| expo | 57.0.26 | MIT | all |
| openmls (crate) | 0.9.0 | MIT | S-A |
| openmls_rust_crypto / openmls_basic_credential / openmls_memory_storage | 0.6.0 each (or whatever openmls 0.9.0 requires) | MIT | S-A |
| uniffi (crate) | =0.31 (pinned by uniffi-bindgen-react-native's Cargo.toml) | MPL-2.0 | S-A |
| uniffi-bindgen-react-native | 0.31.0-6 (prerelease, `latest` tag) | MPL-2.0 | S-A |
| wasm-bindgen (crate) | 0.2.129, only if SA-3 picks it over ubrn's web target | MIT/Apache-2.0 | S-A |
| ts-mls | 1.6.4 | MIT | S-A fallback |
| @livekit/react-native | 3.0.0 | Apache-2.0 | S-B, S-C |
| @livekit/react-native-webrtc | 144.2.0 | MIT | S-B, S-C |
| @livekit/react-native-expo-plugin | 1.0.3 | Apache-2.0 | S-B, S-C |
| @config-plugins/react-native-webrtc | 15.0.2 | MIT | S-B, S-C |
| livekit-client | 2.22.3 | Apache-2.0 | S-B web; peer of the RN SDK |
| livekit-server-sdk | 2.19.1 | Apache-2.0 | S-B and S-C token scripts |
| expo-callkit-telecom | 0.5.0 | MIT | S-C |
| expo-notifications | 57.0.21 (peer dependency of expo-callkit-telecom) | MIT | S-C |
| react-native-callkeep | 4.3.16 | ISC | S-C fallback |
| react-native-voip-push-notification | 3.3.3 | ISC | S-C fallback |
| expo-task-manager | 57.0.21 | MIT | M1+ (carry-over from M0) |
| ws | 8.22.0 (>= 8.22.0 required) | MIT | M1+ realtime gateway |
| @noble/hashes | 2.4.0 | MIT | M1+ |
| nx and @nx/* | 23.2.1 | MIT | M1 workspace |
| license-checker-rseidelsohn | 5.0.1 | BSD-3-Clause | M1 license gate |

## apps/mobile (M1 S6)

Set from `expo-template-default@57.0.28` and `expo@57.0.26`'s `bundledNativeModules.json`, checked with `npm view` on 2026-10-05. `apps/mobile/package.json` is the source of truth; this block records the licenses and why.

| Package | Version | License | Note |
|---|---|---|---|
| expo-router | ~57.0.24 | MIT | Router shell |
| react / react-dom | 19.2.3 | MIT | Exact, as in the SDK 57 template |
| react-native | 0.86.3 | MIT | Exact, as in the SDK 57 template |
| react-native-web | ~0.21.0 (installed 0.21.3) | MIT | Web build |
| react-native-reanimated / react-native-worklets / react-native-gesture-handler | 4.5.1 / 0.10.1 / ~2.32.0 | MIT | Peers of expo-router and expo-modules-core; pinned so pnpm does not auto-install newer, mismatched versions |
| jest-expo / jest | ~57.0.5 / 29.7.0 | MIT | jest-expo 57 depends on Jest 29 packages |
| @testing-library/react-native | 13.3.3 | MIT | 14.x needs the new `test-renderer` package; jest-expo 57 brings react-test-renderer 19.2.3 |
| eslint-config-expo | ~57.0.2 | MIT | Flat config |
| lightningcss (transitive, via @expo/metro-config) | 1.33.0 | MPL-2.0 | Build tooling; not in the web bundle (README, Licenses) |

## libs/server/kafka (M1 S4b)

Checked with `npm view` on 2026-10-05. `package.json` is the source of truth.

| Package | Version | License | Note |
|---|---|---|---|
| @confluentinc/kafka-javascript | 1.10.1 | MIT | librdkafka binding with a KafkaJS-compatible API (`KafkaJS` export). Its install script downloads a prebuilt binary (darwin-arm64 confirmed); `pnpm-workspace.yaml` allows the build. linux-x64 prebuilt not yet confirmed here (S7 CI). Fallback: kafkajs 2.2.4 (MIT, unmaintained since 2023) |
| @testcontainers/redpanda | 12.2.0 | MIT | `startRedpanda()` in `libs/server/testing`; image `redpandadata/redpanda:v26.2.3` as in the compose file |


## libs/server/observability (M1 S4c)

Checked with `npm view` on 2026-10-05. `package.json` is the source of truth. All Apache-2.0 (`pnpm license:check` OK).

| Package | Version | License | Note |
|---|---|---|---|
| @opentelemetry/sdk-node | 0.222.0 | Apache-2.0 | `NodeSDK`: tracer provider, async-context manager, W3C propagator. No auto-instrumentation: spans are made by hand so they survive the esbuild bundle |
| @opentelemetry/api | 1.9.1 | Apache-2.0 | |
| @opentelemetry/exporter-trace-otlp-http | 0.222.0 | Apache-2.0 | OTLP/HTTP to otel-lgtm on host port 4106 (`OTEL_EXPORTER_OTLP_ENDPOINT`) |
| @opentelemetry/sdk-trace-base | 2.11.0 | Apache-2.0 | `BatchSpanProcessor`; `InMemorySpanExporter` in tests |

## libs/ui/tokens, libs/ui/theme, apps/mobile theme (M2 S1)

Re-checked with `npm view` on 2026-10-05; licenses from the same call. `package.json` files are the source of truth.

| Package | Version | License | Note |
|---|---|---|---|
| react-native-unistyles | 3.4.0 | MIT | Design-system styling (ADR 0007). Runs under Expo 57 / RN 0.86.3 on the web export with its Babel plugin (`apps/mobile/babel.config.js`); native not run (needs a dev build). Peers: react-native >=0.81, react-native-reanimated and react-native-edge-to-edge (both optional), react-native-nitro-modules, @react-native/normalize-colors |
| react-native-nitro-modules | 0.37.1 | MIT | Peer of Unistyles; jest replaces it with `react-native-unistyles/mocks` |
| @react-native/normalize-colors | 0.86.3 | MIT | Peer of Unistyles; pinned to the version react-native 0.86.3 itself depends on (npm `latest` is 0.87.1) |
| babel-preset-expo | ~57.0.13 | MIT | Named in `apps/mobile/babel.config.js`; same range as `expo` 57.0.26's own dependency |
| @playwright/test | 1.63.0 | Apache-2.0 | Root devDependency. `mobile:theme-e2e` (Chromium, browser build `chromium-1243`); `ui-kit:snapshot` (S4) reuses it inside the container below |

## apps/ui-kit (M2 S3)

Re-checked with `npm view` on 2026-10-05; licenses from the same call. `apps/ui-kit/package.json` is the source of truth.

| Package | Version | License | Note |
|---|---|---|---|
| storybook | 10.6.1 | MIT | Web host (`storybook build`). An empty stories glob only warns and exits 0, so `ui-kit:build` also runs `scripts/check-stories-index.js` on `index.json` |
| @storybook/react-native-web-vite | 10.6.1 | MIT | Framework for the web build; brings `vite-plugin-rnw` 0.0.11 and `vite-tsconfig-paths` 6.1.1 (resolves `@wisetalk/ui-*` from `apps/ui-kit/tsconfig.json`). `vite-plugin-rnw` has no `license` field in its package.json (file is MIT), so `tools/license-check` reads it as `MIT*` and rejects it |
| vite | 8.3.2 | MIT | Peer of the framework (supports ^5 to ^8) |
| @storybook/react-native | 10.6.0 | MIT | RN entry; `withStorybook` in `apps/ui-kit/metro.config.js` generates `.rnstorybook/storybook.requires.ts`. Peer `react-native-safe-area-context` 5.8.0 vs installed ~5.7.0 (same as `apps/mobile`): pnpm warns, bundle builds. Transitive `mdn-data` 2.0.14 (via react-native-svg, css-tree) is CC0-1.0, not on the allowlist (plan R3) |
| mcr.microsoft.com/playwright | v1.63.0-noble | Apache-2.0 (Playwright) | Docker image that runs `ui-kit:snapshot` and `snapshot:update`; the tag must equal the root `@playwright/test` pin (`apps/ui-kit/scripts/snapshot-lib.test.js` checks it). Baselines in `apps/ui-kit/snapshots` are only valid from this image; ubuntu 24.04 base, Chromium from the same Playwright release. Pulled digest `sha256:eff16c30e6f3` |

## libs/ui/primitives (M2 S5a)

Checked with `npm view` on 2026-10-05. `libs/ui/primitives/package.json` is the source of truth (exact pins); `apps/ui-kit` pins the same two Icon packages. `pnpm license:check` OK.

| Package | Version | License | Note |
|---|---|---|---|
| lucide-react-native | 1.52.0 | ISC | Icon set (R1 default). Peer `react-native-svg` ^12-^15. Jest maps it to its CJS build (`libs/ui/primitives/jest.config.js`) because jest-expo does not transform its ESM |
| react-native-svg | 15.15.4 | MIT | Exact match of Expo SDK 57 `bundledNativeModules.json` (npm latest is 15.15.5) |
| react-native-web / react-dom | 0.21.3 / 19.2.3 | MIT | Devdeps of the lib so Vite resolves `react-native` imported from `libs/ui` (same single installed copy as the app) |

## libs/ui/primitives interactive (M2 S5b)

Checked with `npm view` on 2026-10-05; licenses from the same call. No new versions: these are the pins `apps/mobile` and `apps/ui-kit` already use, now also devDependencies of `libs/ui/primitives` (Sheet and its jest run). `react-native-reanimated` 4.5.1 peers `react-native` 0.83 - 0.86 and `react-native-worklets` 0.10.x; RN here is 0.86.3. npm `latest` today is reanimated 4.7.1, worklets 0.13.0, gesture-handler 3.3.0: not taken, outside the Expo 57 / reanimated 4.5 peer window.

| Package | Version | License | Note |
|---|---|---|---|
| react-native-reanimated | 4.5.1 | MIT | Sheet open/close. Jest runs the real library on the JS thread (`libs/ui/primitives/jest.setup.ts`, resolver `react-native-worklets/jest/resolver`), not `mock.js` |
| react-native-worklets | 0.10.1 | MIT | `scheduleOnRN`; its Babel plugin is now in `apps/ui-kit/.storybook/main.ts`, without it `useAnimatedStyle` never updates on the web host |
| react-native-gesture-handler | ~2.32.0 (2.32.0) | MIT | Sheet handle drag; `react-native-gesture-handler/jestSetup` mocks only the native module |
| react-native-web | ~0.21.0 | MIT | devDependency of primitives so Vite resolves `react-native` imports made from `libs/ui/primitives` |

## libs/server/kernel Valkey client (M3 S2)

Checked with `npm view` on 2026-10-06 (ioredis 6.0.0 published 2026-07-31, `latest` tag; MIT). `package.json` is the source of truth. ioredis speaks the Valkey protocol; the Context7 index only has ioredis 5.4, so the 6.x types were read from the installed package (`eval`, `Redis` constructor with a URL). `iovalkey` (0.4.0, a fork) and `@valkey/valkey-glide` (2.5.3, native) were not taken: the first is pre-1.0, the second adds a Rust binary to the install.

| Package | Version | License | Note |
|---|---|---|---|
| ioredis | 6.0.0 | MIT | `createValkey()` in `libs/server/kernel`; request-limit counters in `svc-identity` (one Lua script, sorted sets) |
| @testcontainers/valkey | 12.2.0 | MIT | `startValkey()` in `libs/server/testing`; image `valkey/valkey:9.0.6` as in the compose file |

