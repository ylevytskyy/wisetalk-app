# M0 — Spikes plan

Goal: prove or kill the three riskiest technical bets (OpenMLS on iOS/Android/web, LiveKit E2EE on React Native, killed-state incoming Calls) before any M1 scaffolding, each ending in a written go/no-go note.

Spec: `specs/foundation/spec.md` (§ Milestones, § Risks, § Definition of done 2). Decision: `docs/adr/0001-e2ee-mls-openmls.md`. Terms follow `CONTEXT.md`.

## Global constraints

- Expo dev builds, New Architecture on, no Expo Go (spec § Client). **Exception:** S-C ring/answer trials use a Release build (or a dev-client build with an embedded bundle). A force-quit debug build has no Metro bundle to run when CallKit wakes it.
- License gate: every dependency, including transitive ones, must be MIT, Apache-2.0, BSD, ISC, Zlib, Unicode, MPL-2.0, BlueOak-1.0.0, 0BSD, Unlicense, Python-2.0 or CC-BY-4.0 (data only); for dual licenses the permissive option is taken. No AGPL or GPL (ADR 0001). Allowlist widened by the owner on 2026-10-02 after S-A. Enforced per spike with `cargo deny check licenses` (Rust) and `npx license-checker-rseidelsohn@5.0.1 --summary` (JS). Output goes to `evidence/licenses.txt`.
- Every Conversation is an MLS group whose members are Devices (ADR 0001).
- LiveKit media keys come from the MLS exporter secret (ADR 0001). S-B stubs that secret, but the derivation is still exercised.
- Spike code is throwaway. It lives under `spikes/`, M1 code never imports it, and it is exempt from the TDD pipeline. M0 delivers the go/no-go notes and the measured numbers.
- Logs never print key material or plaintext, except the fixed sentinel string `WT-SPIKE-SENTINEL` (spec § Service rules).
- Shared constants. MLS exporter: label `"wisetalk-call"`, context = empty bytes, length 32. Call-key HKDF (S-B): info `"wisetalk-call-v1"` ‖ epoch as a u32 big-endian, output 32 bytes.

### Pinned versions (checked on npm and crates.io, 2026-10-02)

Moved to `docs/versions.md` (M1 S1).

Before installing, workers re-run `npm view <pkg> version`. If a version has changed, they record it in the go/no-go note instead of silently taking it.

## Layout and branches

```
spikes/
  sa-crypto/      core/ (Rust)  module/ (Expo module)  app/ (Expo demo)  relay/ (Node)  GO-NO-GO.md  evidence/
  sb-call-e2ee/   app/ (Expo, RN + web)  token/ (Node)  GO-NO-GO.md  evidence/
  sc-incoming/    app/ (Expo)  push/ (Node)  token/ (Node)  caller/ (web page)  GO-NO-GO.md  evidence/
```

Each spike gets its own branch off `spec/foundation`: `spike/sa-crypto`, `spike/sb-call-e2ee` and `spike/sc-incoming`. The write sets don't overlap, so the three spikes run in parallel. S-B and S-C each keep their own token script on purpose, so no spike imports from another.

`evidence/` holds the screen recordings, device logs, size reports and timing CSVs that the note cites. A claim in the note with no evidence file behind it is graded as not proven.

## Prerequisites (owner)

| Need | For |
|---|---|
| Paid Apple Developer account: VoIP push .p8 key, device provisioning | S-C (iOS), S-B on iPhone, S-A iOS size measurement |
| Physical iPhone and Android phone | S-C (PushKit and killed-state ringing don't work on simulators); S-B Go 1 on iPhone |
| LiveKit Cloud project (Build plan); URL, key and secret in a local `.env`, never committed | S-B, S-C |
| Firebase project with FCM; service-account JSON path in `.env` | S-C (Android) |

S-A runs on simulators, an emulator and a browser. The only exception is its iOS size measurement, which needs a device-architecture release build. That build needs signing, not a device.

The owner confirmed all of these on 2026-10-02 and accepted the S-A size thresholds as proposed. Each note still records device models and OS versions.

---

## S-A — Crypto core: OpenMLS on iOS, Android and web

**Question:** can one OpenMLS Rust core run in an Expo app on iOS and Android (via uniffi) and on web (via WASM), with all three Devices in one MLS group that changes membership?

**Time box:** 5 working days. **Fallback:** ts-mls 1.6.4 in Hermes and the browser, a 2-day sub-spike (SA-5).

**Go (all must hold):**
1. Three Devices (iOS simulator dev build, Android emulator dev build, Chrome via Expo web) join one MLS group. Each Device decrypts exactly one message from each of the other two, 6 decryptions in total. Each message contains `WT-SPIKE-SENTINEL` and the sender's Device id.
2. All three Devices derive the same exporter secret. Each logs a SHA-256 hash of the secret, never the secret itself, and the hashes match.
3. The test-vector categories listed in SA-1 pass on all three platforms.
4. Release-build size delta: ≤ 8 MB per Android ABI, ≤ 10 MB for the iOS app binary (device architecture) and ≤ 2 MB of gzipped WASM. The owner accepted these limits. Exceeding one goes to the owner for a decision; it is not an automatic no-go.
5. Encrypting plus decrypting one 1 KB message takes a median of ≤ 50 ms on the Android emulator (20 runs).

**No-go triggers:** uniffi-bindgen-react-native cannot build against Expo 57 with the New Architecture within the time box; the OpenMLS crypto provider won't compile for `wasm32-unknown-unknown` (OpenMLS's `js` feature is the expected path); the owner rejects a size overrun.

### SA-0 — App shell and shared JS surface
- **Files:** `spikes/sa-crypto/app/{package.json,app.json,App.tsx,src/crypto.ts,src/scenario.ts}`
- **Interfaces (Produces):** `src/crypto.ts` declares the TypeScript type `CryptoCore`, which mirrors the SA-1 methods with `Uint8Array` for bytes. Platform files `src/crypto.native.ts` (SA-2) and `src/crypto.web.ts` (SA-3) implement it. `src/scenario.ts` runs the in-process three-member scenario and the vectors against any `CryptoCore`, and prints `SA RESULT platform=<p> pass=<n>/6 vectors=<n>/<n>`. `package.json` already depends on the local module (`file:../module`) and has the web toolchain.
- **Acceptance:** given a fake `CryptoCore` that passes the bytes through, when `npx tsc --noEmit` runs, then it is clean, and `App.tsx` renders the result line on web.
- **Verify:** `cd spikes/sa-crypto/app && npx tsc --noEmit`
- **Blocked-by:** None
- **Ownership:** after SA-0 lands, only the main thread edits `package.json` and `App.tsx`. SA-2 and SA-3 report any extra dependency instead of adding it.

### SA-1 — Rust core and test vectors
- **Files:** `spikes/sa-crypto/core/{Cargo.toml,deny.toml,src/lib.rs,tests/membership.rs,tests/vectors.rs}`
- **Interfaces (Produces):**
  - `fn new_device(device_id: String) -> Device`
  - `Device::key_package(&self) -> Vec<u8>`
  - `Device::create_group(&self, group_id: Vec<u8>)`. The group config enables the ratchet-tree extension (`use_ratchet_tree_extension(true)`) so a Welcome alone is enough to join.
  - `Device::add_members(&self, group_id: Vec<u8>, key_packages: Vec<Vec<u8>>) -> AddResult { commit: Vec<u8>, welcome: Vec<u8> }`
  - `Device::remove_member(&self, group_id: Vec<u8>, device_id: String) -> Vec<u8>`, which returns the Commit
  - `Device::join(&self, welcome: Vec<u8>) -> Vec<u8>`, which returns the group id
  - `Device::process_commit(&self, group_id: Vec<u8>, commit: Vec<u8>)`
  - `Device::epoch(&self, group_id: Vec<u8>) -> u64`
  - `Device::encrypt(&self, group_id: Vec<u8>, plaintext: Vec<u8>) -> Vec<u8>`
  - `Device::decrypt(&self, group_id: Vec<u8>, ciphertext: Vec<u8>) -> Vec<u8>`
  - `Device::export_secret(&self, group_id: Vec<u8>, label: String, context: Vec<u8>, len: u32) -> Vec<u8>`
  - Errors cross the boundary as one `CryptoError` enum. Ciphersuite: `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`. If the WASM size fails Go 4, the note re-measures with the `CHACHA20POLY1305` variant, which OpenMLS's own wasm demo uses. Storage is in-memory only.
  - Test-vector categories, read from openmls 0.9.0's `test_vectors/*.json`: crypto-basics, key-schedule, secret-tree, message-protection, tree-math. The JSON files are copied into `core/vectors/` so SA-2 and SA-3 can load the same bytes.
- **Acceptance:**
  - Given A and B in a group, when A adds C, then B processes the Commit, C joins from the Welcome, and each of the three decrypts one message from each of the others (6 checks).
  - Given the three-member group, when all three call `export_secret("wisetalk-call", [], 32)`, then the outputs are equal. After A removes C and B processes that Commit, the new epoch's secret differs from the old one.
  - Given C has been removed, when A sends the next message, then C's `decrypt` returns `CryptoError` while B decrypts it.
  - Given the listed vector categories, when they run against the core, then all pass.
- **Verify:** `cd spikes/sa-crypto/core && cargo test && cargo deny check licenses`
- **Blocked-by:** None

### SA-2 — Expo module via uniffi (iOS, Android)
- **Files:** `spikes/sa-crypto/module/**` (generated by `uniffi-bindgen-react-native`, plus its config), `spikes/sa-crypto/app/src/crypto.native.ts`
- **Interfaces:** consumes SA-1 and SA-0's `CryptoCore`. Produces `crypto.native.ts`, which implements `CryptoCore` on the generated module.
- **Acceptance:**
  - Given an iOS simulator dev build, when `scenario.ts` runs, then the log shows `SA RESULT platform=ios pass=6/6 vectors=<n>/<n>` with every vector passing.
  - Given an Android emulator dev build, when `scenario.ts` runs, then the log shows `SA RESULT platform=android pass=6/6 vectors=<n>/<n>`.
- **Verify:** run `npx expo run:ios` and `npx expo run:android` in `spikes/sa-crypto/app`. Save the result lines to `evidence/sa2-ios.txt` and `evidence/sa2-android.txt`.
- **Blocked-by:** SA-0, SA-1

### SA-3 — WASM build on web
- **Files:** `spikes/sa-crypto/core/wasm/**` and `spikes/sa-crypto/app/src/crypto.web.ts`. The core is built either with ubrn's web target or with a wasm-bindgen wrapper; the worker picks one and records why.
- **Interfaces:** consumes SA-1 and SA-0's `CryptoCore`. Produces `crypto.web.ts`.
- **Acceptance:** given `npx expo start --web` in Chrome, when `scenario.ts` runs, then `SA RESULT platform=web pass=6/6 vectors=<n>/<n>` appears with every vector passing.
- **Verify:** `cd spikes/sa-crypto/app && npx playwright test e2e/web.spec.ts`. The spec file, `spikes/sa-crypto/app/e2e/web.spec.ts`, belongs to this slice and asserts the result line.
- **Blocked-by:** SA-0, SA-1

### SA-4 — Three Devices across platforms, measurements
- **Files:**
  - `spikes/sa-crypto/relay/{package.json,server.ts}`: a WebSocket relay that forwards opaque bytes by Device id and stores nothing
  - `spikes/sa-crypto/app/src/crossDevice.ts`
  - `spikes/sa-crypto/GO-NO-GO.md`
  - `spikes/sa-crypto/evidence/*`
- **Interfaces:** consumes SA-2 and SA-3. Relay messages are JSON `{to, from, kind: "kp"|"welcome"|"commit"|"msg", b64}`.
- **Acceptance:**
  - Given the relay on the host and three Devices (iOS sim, Android emu, Chrome), when the iOS Device creates the group and adds the other two, then each Device shows 2/2 messages decrypted from the others (Go 1).
  - Given the group, when each Device logs the SHA-256 of `export_secret("wisetalk-call", [], 32)`, then the three hashes match (Go 2).
  - Given release builds with and without the module (the iOS build for device architecture), when sizes are compared, then the deltas are in `evidence/size.md` (Go 4). Timing over 20 runs is in `evidence/timing-android.csv` (Go 5).
- **Verify:** each Device's screen recording is in `evidence/`, and the relay log shows only ciphertext sizes. The note grades every Go line.
- **Blocked-by:** SA-2, SA-3

### SA-5 — Fallback: ts-mls (runs only on a no-go in SA-2 or SA-3)
- **Files:** `spikes/sa-crypto/fallback-tsmls/**`
- **Acceptance:** the SA-1 membership checks and the SA-4 three-Device scenario both pass with ts-mls 1.6.4 in Hermes (iOS, Android) and in the browser. The note records which Web Crypto or `crypto.getRandomValues` polyfills Hermes needed.
- **Verify:** the same result lines and evidence as SA-2, SA-3 and SA-4, with `platform=<p>-tsmls`.
- **Blocked-by:** a no-go in SA-2 or SA-3

---

## S-B — LiveKit E2EE on React Native and web

**Question:** does `@livekit/react-native` 3.0.0 E2EE, marked `@experimental`, interoperate with `livekit-client` web E2EE using a key derived from an MLS exporter secret? And does a participant without that key get no usable media?

**Time box:** 3 working days. **Fallback:** there is no in-library fallback. On a no-go, the note lists options for the owner: pin a fixed upstream commit, patch locally, or defer call E2EE until after 1:1 messaging. Deferring changes spec DoD 2, so the owner decides.

**Go (all must hold):**
1. A 1:1 Call with E2EE on shows decoded video and audio on both sides for each pairing: iPhone (RN) ↔ Chrome, Android (RN) ↔ Chrome, and iPhone ↔ Android.
2. Two extra Chrome participants join the same room: one with E2EE on and a wrong key, one with E2EE off. Neither decodes media. The observable is `framesDecoded` from `RTCPeerConnection.getStats()` on the inbound video track. It must stay at 0, or produce only undecodable frames, over 10 s; the note says which. Any `EncryptionEvent.EncryptionError` (or the equivalent participant event) is logged as supporting evidence. Its absence alone doesn't fail the check, because the shared-key provider may suppress errors.
3. Rotating the key mid-call (new key index on all key holders) keeps media flowing. The visible gap is ≤ 2 s, measured on the publisher's on-screen millisecond clock overlay as seen by the receiver: the last frame before the gap and the first frame after it.
4. E2EE works on the LiveKit Cloud Build (free) plan. If it doesn't, the note records the plan required and its price, with a docs URL or screenshot. Whether the free plan supports E2EE is currently unverified.

### SB-1 — Call without E2EE (baseline)
- **Files:** `spikes/sb-call-e2ee/token/{package.json,mint.ts}`, `spikes/sb-call-e2ee/app/{package.json,app.json,App.tsx,src/call.native.tsx,src/call.web.tsx,src/ClockOverlay.tsx}`
- **Interfaces:** `mint.ts <room> <identity>` prints a JWT using `livekit-server-sdk`. It reads `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` from `.env`.
- **Acceptance:** given an RN build on iPhone, an RN build on Android and Chrome, all in room `sb-test`, when they join, then each shows the others' video with the clock overlay.
- **Verify:** recording in `evidence/sb1-baseline.mp4`.
- **Blocked-by:** None

### SB-2 — E2EE on, key from a stub exporter secret
- **Files:** `spikes/sb-call-e2ee/app/src/key.ts`, plus edits to `src/call.native.tsx` and `src/call.web.tsx`
- **Interfaces:** `deriveCallKey(exporterSecret: Uint8Array, epoch: number): Uint8Array` uses HKDF-SHA256 with the shared info constant and returns 32 bytes. The stub exporter secret is a fixed 32-byte hex value in `.env`; S-A's `export_secret` replaces it in M6. Native uses `useRNE2EEManager` / `RNKeyProvider` with a shared key. Web uses `ExternalE2EEKeyProvider` with the E2EE worker.
- **Key-form step (first):** the two SDKs treat key input differently. Web `setKey` applies PBKDF2 to a string and HKDF to an ArrayBuffer. RN `setSharedKey` passes a string through raw and base64-encodes a Uint8Array. Before checking Go 1, the worker finds the one input form that gives both sides the same media key, and records it in the note. A mismatch at this step is a setup error, not a no-go.
- **Acceptance:**
  - Given all key holders using the same derived key, when they join, then media is decoded for every pairing (Go 1).
  - Given the wrong-key and E2EE-off Chrome participants, when they join, then their inbound `framesDecoded` meets Go 2.
- **Verify:** `evidence/sb2-e2ee.mp4` and `evidence/sb2-intruders-stats.json` (a `getStats` dump from both extra participants).
- **Blocked-by:** SB-1

### SB-3 — Key rotation and plan check
- **Files:** edits to `src/call.native.tsx` and `src/call.web.tsx`; `spikes/sb-call-e2ee/GO-NO-GO.md`
- **Acceptance:**
  - Given an E2EE call, when every key holder switches to `deriveCallKey(secret, 1)` at key index 1 via a button, then the gap measured on the clock overlay is ≤ 2 s (Go 3).
  - Given the Build-plan project, when E2EE is in use, then it works, or the dashboard or docs state the plan required (Go 4, evidence in `evidence/`).
- **Verify:** `evidence/sb3-rotation.mp4` and the measured gap in `evidence/sb3-gap.txt`. The note grades every Go line, plus the `licenses.txt` output.
- **Blocked-by:** SB-2

---

## S-C — Incoming Call when the app is killed

**Question:** can `expo-callkit-telecom` 0.5.0 ring a killed app on iPhone (PushKit + CallKit) and on Android (Core-Telecom + full-screen intent)? And does answering connect to a LiveKit room within 5 s on Wi-Fi?

**Time box:** 4 working days. **Fallback:** `react-native-callkeep` 4.3.16 + `react-native-voip-push-notification` 3.3.3, a 2-day sub-spike (SC-4).

**Reading of spec DoD 2 ("connects in under 5 s"):** time from the user tapping Answer to `RoomEvent.Connected`, measured on the device's own clock. Push delivery (host sends → ring appears) is recorded separately and is informational. Host and phone clocks are both NTP-synced, and the note states that skew is possible.

**Go (all must hold, on physical devices, Release build):**
1. iPhone with the app force-quit: a VoIP push shows the native CallKit incoming screen in 5/5 trials.
2. Android phone with the app swiped away: a high-priority FCM data message shows the system incoming-call UI in 5/5 trials, full-screen when the screen is locked.
3. Answering joins the LiveKit room with two-way audio. Answer-tap → `RoomEvent.Connected` is < 5 s in 5/5 trials per platform on Wi-Fi, from device-clock timestamps in `evidence/timing.csv`. After connecting, the app calls `fulfillIncomingCallConnected`, well inside the library's `fulfillAnswerCallTimeout`.
4. Declining, or the caller hanging up, dismisses the system UI on both platforms.
5. The iOS app reports the call to CallKit inside the PushKit handler every time; Apple terminates apps that don't. The device log over the 5 trials shows no termination.

### SC-1 — App with expo-callkit-telecom, local ring and push tokens
- **Files:** `spikes/sc-incoming/app/{package.json,app.json,App.tsx,src/calls.ts}`
- **Interfaces:** calls `registerVoIPPush()` at startup. `useVoIPPushToken()` (iOS) and the FCM token (Android, via `expo-notifications`) are shown on screen and logged, for the push scripts.
- **Acceptance:**
  - Given the app in the foreground on both phones, when a "simulate incoming" button reports an incoming call, then the native incoming UI appears and the answer and decline callbacks fire.
  - Given launch, when the app starts, then the push token is shown.
- **Verify:** `evidence/sc1-ios.mp4` and `evidence/sc1-android.mp4`.
- **Blocked-by:** None

### SC-2 — Push senders and killed-state ring
- **Files:** `spikes/sc-incoming/token/{package.json,mint.ts}`, `spikes/sc-incoming/push/{package.json,payload.ts,apns-voip.ts,fcm.ts}`, plus edits to `src/calls.ts`. The library's `example/server/` push sender can be adapted.
- **Interfaces:**
  - `payload.ts` builds the library's `incomingCall` object: `eventId` (UUID), `serverCallId`, `hasVideo`, `caller.{id, displayName}`, and `metadata.{livekitUrl, room, token}`. The token is minted by `token/mint.ts` for the callee identity.
  - `apns-voip.ts <deviceToken> <room>` sends it over HTTP/2 with the .p8 key from `.env`. The topic is `<bundleId>.voip`; the host is `api.sandbox.push.apple.com` for development-signed builds and `api.push.apple.com` for distribution-signed ones. The script picks the host from a flag and the note records which was used.
  - `fcm.ts <fcmToken> <room>` sends an FCM HTTP v1 high-priority data message `{messageType: "incomingCall", incomingCall: JSON.stringify(payload)}`.
  - Both scripts print the send timestamp in ms.
- **Acceptance:** Go 1 and Go 2: 5/5 trials each, app killed, Release build.
- **Verify:** recordings, plus `evidence/push-log.txt` with send timestamps and the device-side receive timestamps.
- **Blocked-by:** SC-1

### SC-3 — Answer into LiveKit, timing
- **Files:** `spikes/sc-incoming/caller/index.html` (a Chrome page that joins the room and publishes microphone audio), plus edits to `src/calls.ts` and `spikes/sc-incoming/GO-NO-GO.md`
- **Acceptance:**
  - Given a ringing killed-state app, when the user answers, then the app reads `metadata` from the payload, joins the room, hears the caller page, and calls `fulfillIncomingCallConnected` (Go 3).
  - Given a ringing app, when the caller page hangs up or the user declines, then the system UI closes (Go 4).
- **Verify:** `evidence/timing.csv` (per trial: answer-tap ms, connected ms, delta, all on the device clock) and the device logs. The note grades Go 1–5, plus the `licenses.txt` output.
- **Blocked-by:** SC-2

### SC-4 — Fallback: callkeep + voip-push (runs only on a no-go in SC-1 or SC-2)
- **Files:** `spikes/sc-incoming/fallback-callkeep/**`
- **Acceptance:** Go 1–5 rerun with the fallback libraries. The note records which New Architecture issues (#866–868) were hit and their workarounds.
- **Verify:** the same evidence set as SC-2 and SC-3, under `evidence/fallback/`.
- **Blocked-by:** a no-go in SC-1 or SC-2

---

## Go/no-go note format (every `GO-NO-GO.md`)

1. Verdict: GO, NO-GO, or GO WITH CONDITIONS.
2. Each Go line: the result, the evidence file, and how it was observed (ran on a device, ran in a simulator, or read only).
3. The versions actually used, compared with the pinned table, plus the license-check output.
4. Surprises, workarounds, and what M1 must carry over (build config, Rust targets, entitlements, key form).
5. Time spent versus the time box.

## Waves

- **Wave 1 (parallel):** SA-0, SA-1, SB-1, SC-1.
- **Wave 2 (parallel):** SA-2, SA-3, SB-2, SC-2.
- **Wave 3 (parallel):** SA-4, SB-3, SC-3.
- **Conditional:** SA-5, SC-4.

Agents can do S-A alone. In S-B, the owner runs the physical-phone steps. In S-C, the owner's hands are needed for every ring trial (force-quit, lock, answer). Agents build, install and collect logs.

## Exit

M0 is done when all three `GO-NO-GO.md` notes exist and the owner accepts their verdicts. Any NO-GO goes back before M1 starts: to ADR 0001 for S-A or S-B, and to the spec scope for S-C.

## Progress ledger

One line per slice when it closes verified (commit range, verify result). After a context reset, trust this ledger and `git log` over memory.

- 2026-10-02: plan approved by owner. Worktrees: `../wisetalk-wt/{sa-crypto,sb-call-e2ee,sc-incoming}`. Metro ports: SA 8101, SB 8102, SC 8103; SB token endpoint 3102.
- Wave 1 dispatched: SA-0, SA-1, SB-1, SC-1.
- SA-0: done, spike/sa-crypto e2dcfb1, tsc clean + web SA RESULT 6/6 (fake core).
- SA-1: done, spike/sa-crypto fdc05f8, cargo test 12/12 + deny ok (rerun by orchestrator); openmls vendored with cfg-only patch for vector runners; size (Go 4) must be measured with `--no-default-features` (vectors feature pulls test-utils).
- SA-3: done, spike/sa-crypto da6b48b, Playwright rerun by orchestrator exit 0 (6/6, vectors 28/28; 24 skipped = unsupported ciphersuites); WASM 0.47 MB gzipped without vectors (Go 4 web passes).
- SB-1: built (iOS sim + Android emu builds succeed), blocked_on_user: LIVEKIT_URL missing in .env.
- SC-1: partial, uncommitted. Builds iOS sim + Android emu; Android native incoming UI captured (evidence/sc1-android-incoming.png, checked by orchestrator); iOS sim VoIP token shown; iOS sim call ends ~100 ms after report (no CallKit UI); answer/decline callbacks unproven. Needs google-services.json (Android crashes at load without it) + APPLE_TEAM_ID. Fixes: withIosScene plugin (iOS 27 SDK UIScene), POST_NOTIFICATIONS required on Android 13+.
- SA-2: done, spike/sa-crypto fe259f6, raw Metro logs checked by orchestrator: ios + android pass=6/6 vectors=28/28 (24 skipped, same as web). Native dirs app/ios, app/android are prebuild output (ignored) with a hand UIScene patch + arm64-only gradle prop; SA-4 must turn these into config plugins (reuse sc-incoming withIosScene).
- SA-4: done, spike/sa-crypto 6e4249d, orchestrator checked raw logs: ios/android/web reach decrypted=2/2 (1/2 lines are progress), hashes equal 91c3facd…; sizes Android arm64 +5.84 MB, iOS +4.08 MB, WASM 0.47 MB gz; timing median 0.214 ms (emulator). GO-NO-GO draft: GO WITH CONDITIONS, awaiting owner (license allowlist ruling).
- SB-1: done except iOS 27, spike/sb-call-e2ee 40d830a. Orchestrator checked: web framesDecoded 159/158, Android emu screenshot shows joined + remote web video with clock. iOS 27 sim crashes (UIScene) -> fix first in SB-2; iOS 18.5 sim joined. Physical-phone recording is owner step.
- S-A: owner accepted GO WITH CONDITIONS (2026-10-02); license allowlist widened in Global constraints.
- 2026-10-02: Firebase Android app app.wisetalk.spike.sc registered in the owner's Firebase project (owner-authorised); google-services.json at ~/.config/wisetalk/ (outside repo), path in .env. SC-1 resumed for Android callbacks + FCM token.
- SC-1: done agent-side, spike/sc-incoming ad88f7e. Orchestrator checked logcat: incomingCallReported -> answered -> fulfilled, and declined_or_ended; Firebase init OK with real config. Physical iOS (CallKit UI) pending APPLE_TEAM_ID.
- SB-2: done agent-side, spike/sb-call-e2ee da4a268. Orchestrator checked stats: key holders decode each other; wrong-key intruder 0/0 from all holders; noe2ee intruder receives ~320 frames, decodes 0 (6 noise frames from one). FINDING: E2EE holders decode the unencrypted participant video (320/322) -> M6 must reject unencrypted tracks. Bugs for M1: RN late-join decodes 0 until resubscribe; RN stats polling crash. Key form: hex string to both SDKs (PBKDF2).
- 2026-10-02: secrets for S-C in ~/.config/wisetalk/ (mode 600): APNs key, google-services.json, FCM service-account key (DELETE after M0). .env names: APPLE_TEAM_ID, APNS_KEY_ID, APNS_KEY_PATH, APNS_BUNDLE_ID, FCM_SERVICE_ACCOUNT, FCM_PROJECT_ID.
- SB-3: done agent-side, spike/sb-call-e2ee 5d0801a. Orchestrator checked sb3-gap.txt: web rotation gap 100-132 ms with negative control; receiver rotating 0.5 s+ after sender -> 3.2 s gap (M1: install key on all holders before sender switches). RN rotation written, not run. Go 4: LiveKit docs say E2EE on Cloud at no extra cost; project plan unverified (owner). GO-NO-GO draft: GO WITH CONDITIONS.
- SC-2: Android done agent-side, spike/sc-incoming 35d7f13. Orchestrator checked push-log: 5/5 killed-state rings (swipe-away, not force-stop), 298-439 ms send->native receive, screen-off full-screen UI. iOS blocked: APNs 403 InvalidProviderToken for the configured key and team (checked log) -> owner must fix key. JS does not run on killed-state ring (native report).
- 2026-10-02: owner picks physical iPhone 11 Pro (Wi-Fi) for S-C/S-B; insists on the same APNs key (APNs 403 InvalidProviderToken open; Apple portal needs owner login).
- 2026-10-02: APPLE_TEAM_ID corrected (owner). Orchestrator APNs probe with dummy token -> 400 BadDeviceToken (provider JWT now accepted; was 403 InvalidProviderToken). The same team signs iOS builds.
- SC-3: Android done agent-side, spike/sc-incoming a53979b. Orchestrator checked timing.csv: answer->Connected 739-841 ms (conservative), 5/5 < 5 s. Decline + hang-up dismiss UI; cancel via data FCM + headless expo-task-manager (added, unpinned). fulfillIncomingCallConnected takes requestId. iOS physical (iPhone 11 Pro) pending.
- iOS iPhone 11 Pro: VoIP push accepted (200), CallKit UI shown (owner). Bug: answer -> declined_or_ended 70-100 ms later, no connected (screenshot); trial 1 was app-in-background, not killed (same JS session). Debug agent dispatched.
- iOS iPhone 11 Pro killed-state trials 5/5: CallKit ring + answer->connect 527-1474 ms (evidence/timing-ios.csv via LAN log sink). Root cause of earlier failures: app had no network permission (iOS prompt cannot show on background launch -> M1 must make a network call on first foreground launch). OPEN BUG: no audio either way on iOS after CallKit answer (callee track subscribed, level 0).
- SC iOS: spike/sc-incoming c33a940. Audio fixed: expo-callkit-telecom signals the WebRTC-SDK RTCAudioSession, LiveKit uses LKRTCAudioSession (separate singleton) -> app must registerGlobals({autoConfigureAudioSession:false}) and call LiveKit audioSessionDidActivate on CallKit didActivate, publish mic after. Owner heard tone; caller saw callee mic (max 0.199). Answer->fulfilled 1731 ms on final build (1 trial).
- 2026-10-02: SC iOS final-build trials, spike/sc-incoming 8f2a802. Orchestrator checked device log + timing-ios.csv: killed-state answer 4/4 (548-1297 ms), decline dismisses CallKit, caller hang-up while ringing keeps ringing (no iOS cancel path). Audio heard by owner both ways. **S-C iOS verdict GO WITH CONDITIONS accepted by owner**; iOS cancel (signalling while ringing + VoIP cancel fallback, decline signalled to caller) deferred to M1/M6. Open for S-C: physical Android phone (Go 1-4).
- 2026-10-02: S-B Go 2 "undecodable frames" reading accepted by owner (spike/sb-call-e2ee); carry-over: M6 rejects unencrypted tracks. Repo-root Firebase files moved to ~/.config/wisetalk/ (mode 600); identical google-services.json duplicate removed.
- 2026-10-02: LiveKit plan = Build (owner confirmed). S-B Go 3 accepted (spike/sb-call-e2ee 68d2cff): M1 key rotation = stage-then-switch (all holders install new key index, then sender switches; RN sender switch currently via private frameCryptors, needs a wrapper); hybrid immediate-switch on member removal decided with MLS in M6. S-B open: physical iPhone<->Android E2EE both join orders + Rotate (later, with Android phone). S-C open: physical Android Go 1-4 (later).
- 2026-10-03: carry-overs consolidated in `specs/m0-spikes/carry-overs.md` (from the three GO-NO-GO notes + ledger). **M0 closed** except the deferred physical-Android checks (SB Go 1 iPhone<->Android + Rotate, SC Go 1-4 on Android phone), which stay open and do not block M1.
