# M0 carry-overs

One list of what later milestones must take from the three spikes. Source of each item: the spike's `GO-NO-GO.md` (SA = `spikes/sa-crypto`, SB = `spikes/sb-call-e2ee`, SC = `spikes/sc-incoming`, each on its `spike/*` branch) and the progress ledger in `plan.md`. Section numbers point into those notes. Spike code stays throwaway: M1+ re-implements, it never imports `spikes/`.

## Open M0 checks (deferred until an Android phone is available)

- SB Go 1: physical iPhone <-> Android with E2EE, both join orders, plus the Rotate button on phones (RN rotation never ran). SB "Owner checks" 2.
- SC Go 1-4 on a physical Android phone, someone speaking, lock screen on (`.logs/sc3-trial.sh`, tap Answer by hand). SC §6.
- SC §6: decide `expo-task-manager` headless task vs a small native handler for Android cancel.
- After those: delete the FCM service-account key (command in ledger, 2026-10-02 secrets entry).

## M1 — platform skeleton

Build and tooling:
- iOS 27 SDK needs UIScene: config plugin `withIosScene.js` (SA §4, SB §4, SC §5.5).
- Native builds are arm64-only because Rust is built for aarch64 only: `withArm64.js` (SA §4). Other ABIs not built or measured.
- OpenMLS crate: set default features so ship builds exclude `vectors`/`test-utils`; `ubrn build` has no feature flag (SA §4). Product code needs no openmls patch; the vendored cfg-only patch is for vector runners only.
- ubrn 0.31.0-6 is a prerelease: `npm install --legacy-peer-deps`, the `link-rn` symlink step, `ANDROID_NDK_HOME`; bytes cross as `ArrayBuffer` (strictByteArrays not applied) (SA §4).
- Web: wasm inlined as base64, `import.meta` patched, getrandom `js` feature (SA §4). LiveKit E2EE worker file copied to `public/` (SB §4).
- Gradle ignores env vars as task inputs: clean `android/app/build android/app/.cxx android/build/generated` when switching build env (SA §4).
- Android build crashes at start without `google-services.json`; CI needs a real or placeholder file (SC §5.7). Firebase file names are not in `.gitignore` yet.
- Killed-state call tests need a Release build or embedded bundle (SC §5.1; plan Global constraints).
- License gate in CI: allowlist as widened 2026-10-02 (plan Global constraints); `cargo deny check licenses` + `license-checker-rseidelsohn`. Watch: node-forge (take BSD), lightningcss MPL-2.0 (build tool only, unverified that it is not shipped).
- Pinned versions: carry the plan table; add `expo-task-manager` 57.0.21 (license unverified, assumed MIT) (SC §3); `ws` >= 8.22.0 (8.18.3 has a high advisory) (SA §3); `@noble/hashes` 2.4.0 (SB §3).

Dev environment and test harness:
- Android emulator reaches the host at 10.0.2.2; iOS sim and Chrome at localhost. Dev allows ws://, product needs wss:// (SA §4).
- Playwright video needs `npx playwright install ffmpeg` (SA §4).
- Caller page needs `--autoplay-policy=no-user-gesture-required`; headless Playwright mutes audio, so `HEADED=1` when a person must hear it (SC §5.13).
- RN `getRTCStatsReport()` polling every 1 s crashed Android (RtpReceiver disposed): guard or avoid in test probes (SB §4).

## M3/M4 — identity, devices, messaging (MLS)

- Ship ciphersuite MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519 is covered by the 28 passing vectors; 24 skipped vectors are unsupported ciphersuites (SA §1, accepted).
- Group config: ratchet-tree extension on, one Welcome suffices; creator can add several peers in one Commit. Receivers buffer messages that arrive before their Welcome (SA §4).
- Exporter: label `"wisetalk-call"`, empty context, 32 bytes (plan Global constraints).
- Logs never print key material or plaintext.

## M6 — 1:1 calls + VoIP push

Media E2EE:
- Reject any track where `publication.isEncrypted` is false and any participant whose encryption is not enabled: key holders otherwise decode plaintext video (SB §4 SECURITY, ledger FINDING).
- Key form: hex string to both SDKs (PBKDF2 on both). A Uint8Array is HKDF on web and PBKDF2 native (SB §4).
- Rotation is stage-then-switch: every holder installs the new key index, then the sender switches. A receiver 0.5 s late saw ~3.2 s black (SB Go 3, accepted). Hybrid immediate switch on member removal is decided with the MLS design in M6.
- Web `ExternalE2EEKeyProvider.setKey` has no index: spike used a subclass calling protected `onSetEncryptionKey(material, undefined, 1)`. Needs a wrapper or upstream patch (SB §4).
- RN sender switch uses the private `frameCryptors` map + `setKeyIndex(1)`; needs a wrapper or patch; unproven at runtime (SB §4).
- RN late join decodes 0 frames until resubscribe (3/3); needs a real fix, e.g. keyframe request after cryptor attach (SB §4).
- Call-key HKDF: info `"wisetalk-call-v1"` ‖ epoch u32 BE, 32 bytes (plan Global constraints).

Incoming call:
- JS does not run at ring time from a killed app: anything needed before Answer (LiveKit token, caller info) goes in the push `metadata` or runs natively (SC §5.2).
- `fulfillIncomingCallConnected` takes the answered event's `requestId`, not the call id (SC §4).
- Answered event is queued natively and flushes when JS attaches the listener at module load: register listeners at import time (SC §4).
- iOS: the network permission prompt never shows on a VoIP background launch; the app must make a network call on its first foreground launch (SC §5.11).
- iOS audio: `registerGlobals({autoConfigureAudioSession:false})`, call LiveKit `audioSessionDidActivate` on CallKit `didActivate`, publish mic after. `Failed to start playout: -1` is benign (SC §5.12).
- Android 13+: request `POST_NOTIFICATIONS` and `RECORD_AUDIO` before the first call, not at Answer (SC §5.6).
- Cancel while ringing (owner deferred to M1/M6): Android works via data FCM `callEnded` + `expo-task-manager` headless task calling `reportCallEnded`; must match the active call by id and parse the exact payload field (SC §5.3, §5.8). iOS has no cancel path: woken app opens signalling and ends CallKit on a cancel message, VoIP cancel push as fallback that reports-then-ends natively (SC §5.14).
- Decline must be signalled back to the caller; iOS reports decline and end with the same status, so distinguish them in app state (SC Go 4).
- Hang-up while connected = LiveKit `ParticipantDisconnected` (SC §5.4).
- Not tested: TURN, network change, mobile data (SC §5.10).
- Timing margin: answer -> connected under 1.5 s vs 5 s budget (SC Go 3); real-device Android timing still open.
