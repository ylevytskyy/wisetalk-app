# 0014 — Group Calls: LiveKit SFU Lifecycle, MLS Epoch Key Rotation, and Mid-Call Eviction

## Context

WiseTalk M8 adds encrypted Group Calls (up to 32 active participants, up to 8 video tiles on screen) on top of M6 1:1 Calls (`svc-calls`, `svc-notifications`, `libs/client/calls`, ADR 0012) and M7 Groups (`svc-groups`, `svc-messaging`, ADR 0013). Four concrete constraints in the existing codebase shape the design:

1. **Current-epoch-only MLS call-key export (`libs/client/crypto/core/src/call.rs:97-103`):** `Device::export_call_key` exports `"wisetalk-call"` from OpenMLS's *current* epoch only; past epoch exporter secrets are not retained. Consequently, a member added mid-call can only derive the *new* epoch's call key, and existing call participants must rotate their LiveKit E2EE key whenever the Group's MLS epoch advances.
2. **Stage-then-switch vs. removal forward secrecy (`specs/m0-spikes/carry-overs.md:44-46`, ADR 0012):** Normal epoch advances (member added, External Commit join, self-update) should stage the new key index on all receivers before senders switch to avoid unnecessary video blackouts. Conversely, when a member is *removed* mid-call, waiting on a grace window delays forward secrecy and leaves the removed device subscribed to the SFU room.
3. **Large-group push fan-out ceiling (`specs/foundation/spec.md:23`):** A Group may contain up to 256 Accounts (1,280 Devices). Blasting PushKit VoIP pushes to all 1,280 Devices on call start would violate iOS PushKit abuse guidelines and ring hundreds of phones simultaneously, while small groups (≤ 8 Accounts) expect phone-like ringing.
4. **1:1 assumptions in `svc-calls`:** M6 stored a scalar `callee_account_id` and `accepted_device_id`, acquired busy locks on both caller and callee at start, and ended the entire call whenever either participant hung up.

## Decision

- **Group Call lifecycle in `svc-calls`:**
  - Extend `calls.calls` with `kind` (`'dm' | 'group'`, default `'dm'`) and nullable `callee_account_id`, plus a partial unique index enforcing **at most one `ACTIVE` group call per `conversation_id`** (`409 GROUP_CALL_ALREADY_ACTIVE`).
  - Add a `calls.call_participants` table tracking active devices (`call_id`, `account_id`, `device_id`, `joined_at`, `last_heartbeat_at`, `left_at`, `leave_reason`), enforcing `<= 32` active participants (`409 CALL_FULL`).
  - Any current Group member can start or join a Group Call (`svc-calls` authorizes via `svc-messaging.ListConversationMembers`, which adds `kind` and `current_epoch` to its response). Starting a Group Call enters `ACTIVE` immediately for the starter; leaving disconnects only that device. The call ends and deletes the LiveKit room only when the last active participant leaves or an abandoned-participant heartbeat sweeper (`> 120 s` stale heartbeat) drains the room to 0.
  - Per-Account Valkey busy locks (`call:busy:<accountId>`) still prevent one Account from being in two calls simultaneously, but a busy peer never blocks a Group Call from starting — busy peers are simply skipped for VoIP ringing and can join once free.
- **Tiered notification fan-out (zero-plaintext):**
  - Groups with **≤ 8 Accounts:** fan out WS `call.invite` + zero-plaintext VoIP `INVITE` push (ring-window token `<= 60 s`) to non-busy peer devices, *and* show an in-chat "Ongoing call — Join" banner.
  - Groups with **> 8 Accounts:** skip VoIP ringing; fan out WS `call.started` + zero-plaintext `NotificationsService.SendGroupCallAlertPush` (carrying only opaque `call_id`, `conversation_id`, `call_type`, `started_at_ms` — never group title or caller name) and rely on the in-chat Join banner.
  - We accept no full-screen VoIP ring for groups > 8 Accounts in exchange for avoiding PushKit abuse and mass-ringing disruption.
- **MLS epoch key rotation & LiveKit key indexing:**
  - Map MLS epoch to LiveKit key index deterministically via `keyIndex = epoch % 256` and explicitly configure `{ keyringSize: 256 }` on both web and native `ExternalE2EEKeyProvider` instances (overriding LiveKit's default `keyringSize = 16`). On web (`livekit-client@2.22.3`), `stageCallKey(index, keyHex)` emits `KeyProviderEvent.SetKey` with `updateCurrentKeyIndex = false` (and overrides `getKeys()`/`getLatestManuallySetKeyIndex()` so reconnect replay never activates an unswitched staged key), while `switchCallKey(index)` emits with `updateCurrentKeyIndex = true`.
  - Late-joiners join using their **current** MLS epoch (`keyIndex = currentEpoch % 256`), not the epoch frozen at `StartCall`.
  - Both the **committer** (`GroupsEngine` after `mergePendingCommit`, since `svc-messaging` skips `senderDeviceId` on Commit fan-out) and **peers** (`ChatEngine` after `processCommitEnvelope`, deriving `isRemoval = removedLeafIndices.length > 0`) invoke `CallEngine.handleMlsEpochAdvanced`:
    - **Non-removal Commit (Add / External Commit / Self-Update):** call `stageCallKey(newKeyIndex, keyHex)` immediately, then `switchCallKey(newKeyIndex)` after a bounded stage grace window (`1500 ms` default) so peers can stage the receiver key before senders switch.
    - **Removal Commit:** call `stageCallKey(newKeyIndex, keyHex)` and `switchCallKey(newKeyIndex)` **immediately** (hybrid immediate switch), prioritizing post-removal forward secrecy over a brief (~1–3 s) media glitch.
- **Immediate mid-call eviction (`svc-groups → svc-calls`):**
  - Add `CallsService.EvictParticipants(conversationId, deviceIds, reason)` on `svc-calls`, which marks the devices left (`leave_reason = 'evicted'`), releases their busy locks, invokes `LiveKitService.removeParticipant(roomName, deviceId)` (best-effort), broadcasts `call.participant_left` to remaining participants, and ends the call if 0 active participants remain.
  - `svc-groups` calls `EvictParticipants` best-effort (short timeout, non-blocking) after `RemoveMember` and `LeaveGroup` commit. Even if `svc-calls` is transiently unreachable, MLS Remove Commit key rotation immediately prevents the removed device from decoding post-removal media frames.

## Consequences

- Zero breaking changes to M6 1:1 Calls (`kind = 'dm'` retains exact 1:1 ringing, busy-lock, and hang-up semantics).
- `svc-groups` gains an optional, best-effort dependency on `svc-calls` (`EvictParticipants`); `svc-calls` does not depend on `svc-groups` (no circular dependency).
- `svc-calls`, `svc-notifications`, APNs, FCM, and LiveKit SFU continue to see zero plaintext audio/video, zero MLS keys, and zero group titles or member names.
- Revisit the 8-Account VoIP ring threshold or Admin "End call for all" only if closed-beta user feedback demands configurable per-group ringing or host moderation controls.

## Alternatives

- **Soft crypto-only eviction (no LiveKit `removeParticipant`):** avoids adding a `svc-groups → svc-calls` gRPC hook, but leaves a removed user occupying a LiveKit participant slot (counting against the 32-participant cap) and seeing active-speaker metadata until they manually hang up. Rejected.
- **Keep a fixed per-call symmetric key distributed via MLS Envelope (no epoch rotation):** avoids LiveKit key rotation on member joins, but breaks post-removal forward secrecy unless rotated anyway, and adds an extra round-trip before joiners can decode media. Rejected.
- **No VoIP ringing for any Group Call (banner-only for all sizes):** simpler `svc-calls` fan-out, but makes 3–5 person family/team calls easy to miss when apps are backgrounded or killed. Rejected in favour of the ≤ 8 Account threshold.

Status: accepted (2026-11-30)
