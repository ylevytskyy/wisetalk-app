# M6 — 1:1 Calls + VoIP Push

Status: draft (grill-deep, 2026-11-25). Parent: `specs/foundation/spec.md` (M6 line). Glossary: `CONTEXT.md`. Decisions: `docs/adr/0001`, `0004`, `0006`, `0008`, `0011`, `0012`.

## Goal

An end-to-end vertical slice for encrypted 1:1 voice and video Calls with VoIP push signaling across iOS, Android, and web: a signed-in person starts an audio or video Call from a 1:1 Conversation; `svc-calls` authorizes Conversation membership via `svc-messaging`, enforces busy/timeout rules, mints per-Device LiveKit tokens, signals online Devices via `realtime`, and triggers zero-plaintext VoIP `INVITE`/`CANCEL` pushes via `svc-notifications` (APNs PushKit, FCM HTTP v1, and local capture adapter). Both Devices derive the LiveKit E2EE media key from the Conversation's MLS exporter secret in `wt-crypto-core`, reject unencrypted tracks, support mute, speaker, camera toggle/flip, and mid-call audio↔video upgrade, and record E2EE call-event entries (missed, declined, completed + duration) in the chat timeline.

## Resolved decisions

| Area | Decision |
|---|---|
| Push & verification scope | Full `svc-notifications` (gRPC `4208`, APNs PushKit HTTP/2 `.p8` JWT + FCM HTTP v1 high-priority data push + local `capture` provider for CI/Compose) and native `expo-callkit-telecom` + `expo-task-manager` wiring. CI gates on real-LiveKit 2-user + unauthorized 3rd-user E2EE Chromium Playwright (`mobile:calls-e2e`) plus backend/crypto integration tests; native iOS/Android killed-state CallKit/Core-Telecom verified locally on device (matching M3–M5 policy). |
| Killed-state caller display | **Zero-plaintext push** (ADR 0012): VoIP push payload carries only opaque IDs (`callId`, `conversationId`, `callType`, `roomName`, `livekitUrl`, ring-window `livekitToken` with `<= 60 s` TTL, `mlsEpoch`, `expiresAtMs`) — never caller name or phone number. Killed-state CallKit/Core-Telecom shows generic `"WiseTalk Call"` until JS boots on Answer and resolves the local contact from encrypted storage. |
| 1:1 Call feature set | Full 1:1 voice & video: start audio or video call from a 1:1 chat, incoming call ring/accept/decline, caller cancel-while-ringing, 45-second DB-backed ring timeout → missed call, per-Account busy detection (`409 CALLEE_BUSY` / `CALLER_BUSY`, TTL + heartbeat), mute/unmute, speaker/audio route toggle, camera toggle & front/back flip, mid-call audio↔video upgrade, hang-up, and deduplicated E2EE call-event messages (`kind: 'call_event'`, caller-emitted + `callId`-deduped) persisted in the chat timeline. |
| Media E2EE (`wt-crypto-core`) | OpenMLS `export_secret("wisetalk-call", &[], 32)` → HKDF-SHA256 with info `"wisetalk-call-v1" \|\| epoch_u32_be` → 32-byte key formatted as 64-char lowercase hex string (ensures PBKDF2 on both web and RN LiveKit SDKs). Strict client gate rejects any track with `publication.isEncrypted === false` or non-E2EE participant; verifies `localEpoch === invite.mlsEpoch` (draining mailbox once if behind, else failing with `EPOCH_MISMATCH`). Stage-then-switch key wrapper prepares for M8 rotation. |
| Signaling & services | `svc-calls` (gRPC `4207`) + `svc-notifications` (gRPC `4208`) + `svc-messaging.ListConversationMembers` + `edge` `/v1/calls/*` (including `ringing` & `heartbeat`) and `/v1/devices/me/push-tokens` + `realtime` server→client WS frames (`call.invite`, `call.ringing`, `call.accepted`, `call.ended`) over the shared `RealtimeClient`. |
| i18n & Design Tokens | Ukrainian and English for all call UI strings; zero hard-coded strings; all components built on `libs/ui/*` and Design Tokens (`CallControls`, `IncomingCallScreen`, `ParticipantTile` extended backwards-compatibly). |

## User stories

1. **Start and complete an E2EE 1:1 voice or video Call.**
   - *Given* Alice and Bob have an active 1:1 MLS Conversation,
   - *When* Alice taps Call (audio or video) in ChatScreen, Bob sees the incoming call and taps Accept,
   - *Then* both Devices connect to the LiveKit room with E2EE enabled (`isEncrypted === true`), exchange encrypted media tracks, can mute/unmute, toggle/flip camera (including upgrading audio → video mid-call), and when either taps End Call, both return to the chat and an E2EE `completed` call-event entry with duration appears in both timelines.
2. **Cancel while ringing and ring timeout.**
   - *Given* Alice starts a Call to Bob and Bob has not answered,
   - *When* Alice taps Cancel (or 45 seconds elapse without answer),
   - *Then* `svc-calls` transitions the call to `ENDED` (`CANCELLED` or `MISSED`), sends `call.ended` over `realtime` and a VoIP `CANCEL` push via `svc-notifications`, Bob's incoming call UI dismisses immediately, and a `missed` / `cancelled` E2EE call-event entry is recorded.
3. **Decline and busy rejection.**
   - *Given* Alice calls Bob,
   - *When* Bob taps Decline,
   - *Then* Alice's outgoing call screen closes with a declined state and a `declined` call-event is recorded.
   - *Given* Bob is already in a `RINGING` or `ACTIVE` Call,
   - *When* another Conversation member tries to start a Call to Bob,
   - *Then* `svc-calls` rejects with `409 CALLEE_BUSY` without disrupting Bob's active Call.
4. **VoIP push token lifecycle and zero-plaintext killed-state push.**
   - *Given* a signed-in Device registers an `APNS_VOIP` or `FCM` push token via `PUT /v1/devices/me/push-tokens`,
   - *When* a Call Invite or Cancel occurs for that Device,
   - *Then* `svc-notifications` dispatches a VoIP push containing only opaque call/room IDs and the per-Device LiveKit token (zero caller name or phone number), and invalid/unregistered tokens are automatically pruned.
5. **Authorization and E2EE isolation.**
   - *Given* Charlie is authenticated on WiseTalk but is not a member of Alice and Bob's Conversation,
   - *When* Charlie attempts `POST /v1/calls` for Alice and Bob's `conversationId` or `POST /v1/calls/:callId/accept`,
   - *Then* `edge` returns `403 NOT_A_MEMBER`.
   - *Given* a 3rd LiveKit participant joins the room without the Conversation's MLS call key (or publishes an unencrypted track),
   - *Then* the 3rd participant cannot decode encrypted frames and Alice/Bob reject any unencrypted track.

## Definition of done

See `specs/m6-calls/task.md` § Done criteria (canonical checklist). Every item is a falsifiable check that can fail.

## Deliberately does NOT do

- No Group Calls (> 2 participants, multi-tile grid, or dynamic member-removal mid-call rotation — M8).
- No multi-device call ringing sync across Linked Devices / web + phone history transfer (M9), though `svc-calls` fans out invites to all member Devices of the Conversation so M9 inherits it cleanly.
- No custom TURN server deployment or cellular-to-Wi-Fi handoff testing in CI (M10 / infra).
- No call recording, voicemail, screen sharing, or picture-in-picture overlay in M6.
- No native Keychain/Keystore encrypted caller-name push extension in M6 (generic `"WiseTalk Call"` on killed-state lock screen per ADR 0012).

## Alternatives considered

- **Plaintext caller display handle in VoIP push metadata:** immediate caller name on killed-state CallKit/Core-Telecom, but exposes phone/name metadata to APNs/FCM. Rejected by owner (ADR 0012).
- **Web-only calls in M6 (defer `svc-notifications` and native CallKit/Telecom to M6b):** smaller initial slice, but leaves the VoIP push contract and native CallKit/Telecom wiring unverified against `svc-calls`. Rejected by owner.
- **Send a random call key inside an MLS Envelope instead of MLS exporter:** adds a signaling round-trip before killed-state Answer can initialize E2EE. Rejected in favor of deterministic MLS exporter derivation (ADR 0001, ADR 0012).

## Risks

- **LiveKit E2EE worker & Chromium fake-media WebRTC in CI:** `livekit-client` requires the E2EE web worker script served from `public/livekit-e2ee-worker.js` and Chromium launched with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --autoplay-policy=no-user-gesture-required`; `livekit/livekit-server:v1.13.7` in Testcontainers needs TCP/UDP or `--dev` ICE-TCP (`7881`) reachable on `127.0.0.1` so headless Chromium connects reliably.
- **`@livekit/react-native` E2EE is `@experimental` and `expo-callkit-telecom` is `0.5.0`:** wrap both behind clean platform adapters in `libs/client/calls` so fallback or upstream fixes stay isolated.
- **License gate (`pnpm license:check`):** new packages (`livekit-client`, `livekit-server-sdk`, `@livekit/react-native`, `@livekit/react-native-webrtc`, `@livekit/react-native-expo-plugin`, `@config-plugins/react-native-webrtc`, `expo-callkit-telecom`, `expo-notifications`, `expo-task-manager`) must be verified against `docs/versions.md` and `pnpm license:check`.

## Open questions

1. None blocking — push/verification scope, zero-plaintext VoIP push metadata, and full 1:1 voice/video + chat-timeline call-event scope were resolved during grill-deep (2026-11-25).

## Next implementation step

Execute Wave 1 of `specs/m6-calls/plan.md`: implement MLS call-key exporter in `wt-crypto-core` + web WASM (S1) and scaffold and test `svc-notifications` + `edge` push token registration & CORS `DELETE` support (S2), then proceed to Wave 2 (`S1b` native uniffi + `S3` `svc-calls` / `svc-messaging` / `realtime` / `edge`).
