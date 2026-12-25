# apps/mobile

WiseTalk app shell: Expo SDK 57 (expo 57.0.26, React Native 0.86.3), Expo Router, New Architecture. The New Architecture is always on from SDK 55; there is no switch to set (Expo docs, "Disable the New Architecture in an existing project"). Nx tags: `type:app`, `scope:client`.

## Commands

Run from the workspace root.

| Command | What it does |
|---|---|
| `pnpm nx start mobile` | Metro dev server on port **8107**. Press `w` for web. |
| `pnpm nx build mobile` | `expo export --platform web` into `dist/apps/mobile`. |
| `pnpm nx lint mobile` | ESLint: workspace boundary rule plus `eslint-config-expo`. |
| `pnpm nx test mobile` | Jest. Project `app` renders the root route (jest-expo); project `plugins` tests the config plugins and the prebuild assertions. |
| `pnpm nx typecheck mobile` | `tsc` over `src/`. |
| `pnpm nx run mobile:prebuild-check` | Clean `expo prebuild --no-install` on a temp copy, then checks the generated `ios/` and `android/` (see Native config). No native build runs. |
| `pnpm nx run mobile:theme-e2e` | Builds the web export, serves `dist/apps/mobile`, and checks in Chromium (Playwright) that the themed title and background change to the dark token values when the theme toggle is pressed. Needs `pnpm exec playwright install chromium` once. |
| `pnpm nx run mobile:signup-e2e` | Signup in Chromium against the web export and the real `edge` and `svc-identity` (their `build` output) with Postgres, Valkey and Redpanda in Testcontainers (Docker needed). Reads the code from `POST /v1/dev/otp-sink`. Logs and screenshots go to `.workspace/logs/signup-e2e/`. Needs `pnpm exec playwright install chromium` and the wasm toolchain (`client-crypto:build-wasm`, a dependency of `build`). |
| `pnpm nx run mobile:prebuild` | Generates `ios/` and `android/` in place (git-ignored). Pass `--clean` to wipe first. |

No native builds in M1. Apple and Android toolchains are not needed for any command above.

## Sign-in routes (M3 S10)

`src/app/(auth)`: `/phone` -> `/code` -> `/pin` (optional) and `src/app/(app)/home` (signed in). Logic and screens live in `libs/features/auth`; the route files only navigate. Text is i18next (`uk`, `en`), every string from `libs/features/auth/src/i18n`.

Web calls edge on its own origin (`src/config/auth-base-url.ts`): the refresh cookie is `SameSite=Strict`, so serve the web build behind the same host as edge (the e2e proxy does). Edge answers no cross-origin browser request unless told to. For `expo start --web` (Metro on 8107) against edge on 3105, development only: start edge with `EDGE_CORS_ORIGINS=http://localhost:8107` (comma-separated exact origins, no wildcard; edge refuses to start with it set when `NODE_ENV=production`) and start Metro with `EXPO_PUBLIC_WEB_API_ORIGIN=http://localhost:3105`. Credentials are allowed for the listed origins only. Native apps are not browsers and need neither. `/` redirects to `/phone`; the theme demo is at `/theme`.

## Native storage and randomness (M3 S11)

- `op-sqlite` must be built with SQLCipher: `"op-sqlite": { "sqlcipher": true }` in **both** `apps/mobile/package.json` (Gradle reads it) and the workspace root `package.json` (under pnpm the iOS podspec walks up from `node_modules/.pnpm/...` and reads the root file; `pod install` prints `[OP-SQLITE] using SQLCipher` or `using pure SQLite`). Without it client-store refuses to store MLS state. `mobile:prebuild-check` asserts both files.
- `expo-secure-store`, `expo-crypto` and `@op-engineering/op-sqlite` are app dependencies because autolinking only reads the app's `package.json`.
- Hermes has no `crypto.getRandomValues`; `src/polyfills` (imported first by `index.ts`) installs one from `expo-crypto` when it is missing.
- The Rust crypto module needs its build products (`*.xcframework`, `jniLibs/**/*.a`, git-ignored): `nx run client-crypto:build-native-ios` / `build-native-android` before `expo prebuild` and a native build.
- Native signup runs against a local stack: `pnpm exec tsx e2e/native-stack.ts` (from `apps/mobile`, after `nx run-many -t build -p edge svc-identity svc-keys`) starts Postgres, Valkey, Redpanda in Testcontainers and the three services with edge on 3105; the code comes from `POST /v1/dev/otp-sink`.

## Native config plugins

They are small pure functions over plain data; each plugin wraps them in Expo mods. `withArm64` lives in `plugins/`; `withIosScene` is shared with `apps/ui-kit` and lives in `tools/expo-plugins` (package `@wisetalk/expo-plugins`, referenced from `app.json`). They are re-implemented from the M0 spike plugins, never imported from `spikes/`.

- `withIosScene`: applies the Expo SDK 58 template's UIScene change to the SDK 57 template (iOS 27 SDK requires the scene life cycle). It adds `UIApplicationSceneManifest` to Info.plist, makes `AppDelegate` conform to `ExpoReactNativeFactoryProvider`, removes window creation from `AppDelegate`, and appends `SceneDelegate: ExpoAppSceneDelegate`. It throws if the template no longer has the lines it rewrites.
- `withArm64`: Android `reactNativeArchitectures=arm64-v8a`; iOS `ARCHS = arm64` on the app target (Rust crypto is built for aarch64 only, so other ABIs are not built). It throws if no app build configuration is found.

Tests use fixtures copied from `expo-template-bare-minimum` 57.0.28 (input) and 58.0.12 (independent expected values); see `plugins/__tests__/fixtures/README.md`. The `withIosScene` tests keep their own copies of the fixtures they use under `tools/expo-plugins/__tests__/fixtures`. When the SDK moves, refresh both sets: a failing plugin test then means the template changed.

## Host addresses in development

`src/config/endpoints.ts` picks the edge address. The edge service listens on port 3105.

| Client | Host to use | Why |
|---|---|---|
| iOS simulator | `localhost` | Shares the Mac network. |
| Web (Chrome) | `localhost` | Same. |
| Android emulator | `10.0.2.2` | The emulator's own `localhost` is the emulator. `10.0.2.2` is its alias for the host machine. |
| Physical phone | LAN address of the dev machine, set as `EXPO_PUBLIC_DEV_HOST` | `localhost` is the phone itself. The local stack binds `127.0.0.1` only (plan AC-5), so the edge must listen on the LAN interface, or use `adb reverse tcp:3105 tcp:3105` on Android over USB. Both are for the slice that adds the edge (S4a). |

## ws:// vs wss://

- Development: plain `http://` and `ws://` to the dev machine.
  - Android: `android/app/src/debug/AndroidManifest.xml` sets `usesCleartextTraffic="true"` (seen in the SDK 57 prebuild output). A release build does not, so cleartext is blocked there.
  - iOS: the prebuilt Info.plist sets `NSAllowsLocalNetworking=true` and `NSAllowsArbitraryLoads=false`, so cleartext is meant for local-network hosts only. Not tested on a device in M1.
- Production: `resolveEndpoints` accepts only an `https://` base URL from `EXPO_PUBLIC_API_URL` and derives `wss://`. It throws on `http://` and on a missing value. The value is read when first used, so a bundle built without it starts and fails only where it needs the API.

## Gradle caveat

Gradle does not treat environment variables as task inputs. `EXPO_PUBLIC_*` values are inlined into the JS bundle at build time, so changing `EXPO_PUBLIC_DEV_HOST` or `EXPO_PUBLIC_API_URL` between native builds can reuse stale output. Clean first:

```sh
rm -rf android/app/build android/app/.cxx android/build/generated
```

(M0 finding, `specs/m0-spikes/carry-overs.md`; first relevant at the first native build in M3/M6.)

## Licenses

`pnpm license:check` scans the workspace root and this app's production dependencies. `lightningcss` (MPL-2.0) is a production dependency of `@expo/metro-config` (Expo's CSS tooling). It is on the allowlist, and it is not in the web bundle: `grep -c lightningcss dist/apps/mobile/_expo/static/js/web/*.js` returns 0.

## Not covered here

- `@nx/expo` is not used. Its 23.2.1 generator ships install constants for Expo SDK 53 to 56 only, and generates a non-Router template. This app is hand-set for SDK 57 and runs its targets through `nx:run-commands`.
- Firebase files for Android push land in M6. Android builds crash at start without `google-services.json`; nothing here builds Android natively.
