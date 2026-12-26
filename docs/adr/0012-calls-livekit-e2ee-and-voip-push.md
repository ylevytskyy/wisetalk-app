# 0012 — 1:1 Calls: LiveKit E2EE from MLS Exporter & Zero-Plaintext VoIP Push

## Context

WiseTalk 1:1 voice and video Calls run over LiveKit SFU (`livekit/livekit-server`) and must ring killed-state iOS and Android devices via CallKit/PushKit and Android Core-Telecom (foundation spec, ADR 0001). Two security and platform constraints from the M0 spikes (`specs/m0-spikes/carry-overs.md`) govern the design:

1. **Media E2EE key derivation & enforcement:** LiveKit E2EE keys must be derived from the Conversation's MLS state so media encryption is bound to Conversation membership without trusting the SFU or `svc-calls`. Both web (`livekit-client`) and native (`@livekit/react-native`) use PBKDF2 when given a hex string key (whereas `Uint8Array` diverges between HKDF on web and PBKDF2 on native). Furthermore, LiveKit key holders will silently decode plaintext tracks unless the client explicitly rejects tracks where `publication.isEncrypted === false` and participants without E2EE enabled.
2. **Killed-state VoIP push privacy:** On iOS, PushKit wakes the app in the background and `expo-callkit-telecom` must report the incoming call to CallKit before JS can execute (M0 SC §5.2). Putting the caller's name or phone number in the VoIP push payload would expose social-graph / PII metadata to Apple APNs and Google FCM servers.

## Decision

- **MLS exporter → HKDF call key:** `wt-crypto-core` exports a 32-byte secret via OpenMLS `export_secret("wisetalk-call", &[], 32)` for the Conversation's current MLS epoch and derives the 32-byte LiveKit media key via HKDF-SHA256 with info `"wisetalk-call-v1" || epoch_u32_be`, encoded as a 64-char lowercase hex string passed to both web and native LiveKit SDKs.
- **Strict E2EE track gate:** `libs/client/calls` refuses to subscribe/render any remote track whose `publication.isEncrypted` is `false` or from any participant without E2EE enabled, disconnecting with `E2EE_REQUIRED`.
- **Stage-then-switch rotation interface:** `libs/client/calls` wraps web `ExternalE2EEKeyProvider` and native `frameCryptors` behind a single `stageCallKey(index, keyHex)` / `switchCallKey(index)` seam so M8 Group Calls inherits key rotation without changing the call engine.
- **Conversation-scoped call auth & LiveKit token hygiene (`svc-calls`):** `svc-calls` (gRPC `4207`) authorizes every `StartCall` via `svc-messaging.ListConversationMembers(conversationId, callerDeviceId)` over internal authenticated gRPC, enforces per-Account active-call busy locks in Valkey (with bounded TTLs + heartbeat renewal so crashed clients never wedge an Account), and mints minimal-grant per-Device LiveKit tokens (`room: wt-call-<callId>`, `roomJoin: true`, `roomCreate: false`, `canPublish: true`, `canSubscribe: true`). Tokens embedded in VoIP pushes are tightly bounded to the ring window (`<= 60 s`); `AcceptCall` mints a fresh active-call token (`3600 s`), and `CancelCall`, `DeclineCall`, `EndCall`, and the DB-backed ring-timeout sweeper all invoke `RoomServiceClient.deleteRoom(roomName)` (best-effort) so ended/cancelled rooms cannot be rejoined with a previously pushed token. `svc-calls` stores only opaque IDs (`call_id`, `conversation_id`, `caller_device_id`, `call_type`, `mls_epoch`, state, timestamps) — zero phone numbers or display names.
- **Zero-plaintext VoIP push (`svc-notifications`):** `svc-notifications` (gRPC `4208`) stores per-Device push tokens (`APNS_VOIP`, `APNS_ALERT`, `FCM`) and delivers VoIP `INVITE` / `CANCEL` payloads containing only opaque IDs (`callId`, `conversationId`, `callType`, `roomName`, `livekitUrl`, `livekitToken` with `<= 60 s` ring TTL, `mlsEpoch`, `expiresAtMs`). Killed-state CallKit/Core-Telecom displays a generic `"WiseTalk Call"` label until JS boots on Answer and resolves the local contact name from encrypted storage. We accept a generic caller label on the killed-state lock screen in exchange for keeping Apple/Google push relays completely blind to caller identity and phone numbers.
- **Cancel-while-ringing:** Android uses a high-priority data FCM `callEnded` message handled by an `expo-task-manager` headless task calling `reportCallEnded`. No cancel push goes to iOS: every VoIP push there has to show a call, so a cancel would ring again. The woken app checks `GET /v1/calls/:callId` when the call is reported and every few seconds while it rings.
- **Push envelope:** the invite travels in the form `expo-callkit-telecom` parses natively, an `incomingCall` event with `eventId`, `serverCallId`, `hasVideo`, `caller` and `metadata` (an object for APNs, a JSON string for FCM). `caller` holds the conversation id and the generic label only.
- **System call screen and media:** `libs/client/calls/src/voip-bridge.ts` joins the system screen and the call engine. An answer is confirmed to the system after the LiveKit room is connected; on iOS the microphone starts only once CallKit has activated the audio session, so LiveKit does not configure the session of a call CallKit shows.

## Consequences

- `svc-calls`, `svc-notifications`, APNs, FCM, and LiveKit SFU never see call audio/video plaintext, MLS keys, caller names, or phone numbers.
- A third party who obtains a LiveKit room token without the Conversation's MLS epoch secret cannot decode media frames, and cannot inject unencrypted tracks.
- `svc-calls` depends on `svc-messaging` (`ListConversationMembers`) over internal authenticated gRPC, matching `svc-media` (ADR 0011).
- Revisit the generic killed-state caller label only if user feedback requires caller-name display on lock screen, in which case implement per-device Keychain/Keystore encrypted push metadata decryption in a native iOS/Android handler.

## Alternatives

- **Plaintext caller display name/phone in VoIP push metadata:** shows caller identity immediately on killed-state lock screen, but leaks PII and social-graph metadata to APNs and FCM. Rejected by owner.
- **Per-device native Keychain/Keystore push-payload encryption in M6:** preserves both lock-screen caller names and push privacy, but requires custom Swift/Kotlin crypto extensions outside the Expo JS runtime before M6 ships. Deferred; revisit post-v1 if needed.
- **Per-call random symmetric key sent inside an MLS Envelope (instead of MLS exporter):** requires an extra round-trip before the callee can set up the LiveKit cryptor from a killed-state push; MLS exporter lets both Devices derive the key locally from `(conversationId, mlsEpoch)` with zero extra round-trips. Rejected.

Status: accepted (2026-11-25)
