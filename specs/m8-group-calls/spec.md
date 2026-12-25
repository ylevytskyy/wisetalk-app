# M8 — Group Calls

Status: approved-decisions (2026-11-30). Parent: `specs/foundation/spec.md` (M8 line). Glossary: `CONTEXT.md`. Decisions: `docs/adr/0001`, `0004`, `0007`, `0012`, `0013`, `0014`.

## Goal

End-to-end encrypted Group Voice and Video Calls across web, iOS, and Android on top of LiveKit SFU and MLS: any Group member can start or join an active Group Call (≤ 32 active participants, ≤ 8 video tiles on screen, at most 1 active call per Group); small groups (≤ 8 Accounts) ring via zero-plaintext VoIP push + WS invite while larger groups (> 8 Accounts) notify via WS + zero-plaintext alert push and an in-chat "Ongoing call — Join" banner; leaving disconnects only the caller while the call continues until the last participant leaves; mid-call MLS membership changes rotate LiveKit E2EE keys (stage-then-switch on adds/updates; immediate switch + LiveKit participant eviction on member removal); and zero plaintext media, keys, group titles, or member names ever reach `svc-calls`, `svc-notifications`, push relays, or LiveKit SFU.

## Resolved decisions

| Area | Decision |
|---|---|
| Permissions & lifecycle (`svc-calls`, ADR 0014) | Any current Group member can start or join a Group Call (`<= 32` active participants, at most 1 `ACTIVE` call per Group enforced by partial unique index → `409 GROUP_CALL_ALREADY_ACTIVE`). Starting enters `ACTIVE` immediately; leaving removes only that device (`leaveCall`), and the call ends (+ `deleteRoom`) only when 0 active participants remain or the abandoned-participant heartbeat sweeper (`> 120 s` stale) drains the room. No "End for all" button in v1. |
| Busy locks | Per-Account `call:busy:<accountId>` prevents one Account from being in two calls simultaneously, but a busy peer never blocks a Group Call from starting — busy peers are skipped for VoIP ringing and can join once free. |
| Tiered notifications (zero-plaintext, ADR 0014) | Groups with **≤ 8 Accounts** fan out WS `call.invite` + zero-plaintext VoIP `INVITE` push (`<= 60 s` ring token) to non-busy peer devices AND show the in-chat Join banner. Groups with **> 8 Accounts** skip VoIP ringing and fan out WS `call.started` + zero-plaintext `NotificationsService.SendGroupCallAlertPush` (opaque `call_id`, `conversation_id`, `call_type`, `started_at_ms` only) + in-chat Join banner. |
| E2EE key rotation & late join (`libs/client/calls`, ADR 0014) | LiveKit key index maps deterministically from MLS epoch (`keyIndex = epoch % 256`). Joiners connect using their current MLS epoch key (no strict equality against initial `StartCall` epoch). On non-removal MLS Commits (Add, External Commit, Self-Update), `CallEngine` runs stage-then-switch (`stageCallKey` immediately → `switchCallKey` after a bounded grace window). On Removal Commits, `CallEngine` runs an immediate switch (`stageCallKey` + `switchCallKey` immediately) for forward secrecy. Strict `E2EE_REQUIRED` track gate remains enforced; on violation in a Group Call, the client disconnects locally (`leaveCall`) without ending the call for others. |
| Mid-call eviction (`svc-groups → svc-calls`, ADR 0014) | On `RemoveMember` and `LeaveGroup`, `svc-groups` calls `svc-calls.EvictParticipants` best-effort over internal authenticated gRPC. `svc-calls` marks the evicted devices left (`evicted`), releases their busy locks, calls `LiveKitService.removeParticipant(roomName, deviceId)`, broadcasts `call.participant_left`, and deletes the room if 0 active participants remain. |
| Video grid & UX (`libs/ui/components`, `libs/features/calls`, `libs/features/chat`) | Re-enable audio/video call buttons in `ChatScreen` for Groups (disabled when removed). Show `GroupCallBanner` ("Ongoing call · N participants — Join") in `ChatScreen` (and indicator in `ConversationListScreen`). `ActiveCallScreen` renders up to 8 video tiles prioritized by active speakers + video-on, local self-view, remote mute & speaking indicators, and a participant roster sheet showing all connected members (up to 32). All strings in Ukrainian and English on Design Tokens. |
| Verification & CI | 4-user Chromium Playwright gate against all 10 real services + 5 Testcontainers including real `livekit/livekit-server` (`mobile:group-calls-e2e`), plus service/client unit & integration tests and Storybook light/dark snapshots. Physical-device native LiveKit RN rotation remains a local/non-CI tier per M6 policy. |

## User stories

1. **4-participant E2EE Group Video Call & tiered ringing (Foundation DoD #3).**
   - *Given* Alice, Bob, Charlie, and Dave are members of a 4-Account Group (≤ 8 Accounts),
   - *When* Alice starts a Group Video Call,
   - *Then* Alice enters the active LiveKit room immediately, Bob/Charlie/Dave receive zero-plaintext VoIP `INVITE` push + WS `call.invite` and see an in-chat "Ongoing call — Join" banner, and when Bob, Charlie, and Dave join, all 4 render live encrypted video tracks (`isEncrypted === true`), speaking/mute indicators, and participant count `4`.
2. **Large-group banner notification without VoIP storm.**
   - *Given* a Group with > 8 Accounts (9+ Accounts),
   - *When* Alice starts a Group Call,
   - *Then* `svc-calls` dispatches zero VoIP `INVITE` pushes, sends WS `call.started` + zero-plaintext `SendGroupCallAlertPush` to peers, and peers join via the in-chat Join banner.
3. **Starter leaves, call stays alive & rejoin.**
   - *Given* Alice, Bob, Charlie, and Dave are in an active Group Call started by Alice,
   - *When* Alice taps Leave,
   - *Then* Alice disconnects and sees the in-chat "Ongoing call · 3 participants — Join" banner while Bob, Charlie, and Dave remain connected with uninterrupted media, and Alice can rejoin the same active call.
4. **Mid-call member removal — LiveKit eviction & immediate E2EE key rotation.**
   - *Given* Alice (Admin), Bob, Charlie, and Dave are in an active Group Video Call,
   - *When* Alice removes Charlie from the Group,
   - *Then* `svc-groups` triggers `svc-calls.EvictParticipants` which evicts Charlie's device from LiveKit, Charlie cannot rejoin (`403 NOT_A_MEMBER`), remaining participants immediately switch to the new MLS epoch key and continue encrypted media, and a peer connecting with Charlie's pre-removal epoch key receives `EncryptionError` with `0` decoded frames.
5. **Mid-call late joiner via External Commit — stage-then-switch rotation.**
   - *Given* Alice, Bob, and Dave are in an active Group Call,
   - *When* Eve joins the Group via an Invite Link (External Commit advancing the MLS epoch) and then joins the ongoing Group Call,
   - *Then* Alice, Bob, and Dave stage-then-switch to the new epoch key upon processing Eve's External Commit, and Eve exchanges encrypted audio/video with all three.
6. **Participant cap, single-active-call invariant, & clean teardown.**
   - *Given* an active Group Call,
   - *When* another member tries to start a second simultaneous call in the same Group, *Then* `svc-calls` returns `409 GROUP_CALL_ALREADY_ACTIVE`;
   - *When* a 33rd participant attempts to join, *Then* `svc-calls` returns `409 CALL_FULL`;
   - *When* the last active participant leaves (or all heartbeats expire after `> 120 s`), *Then* the call transitions to `ENDED`, `LiveKitService.deleteRoom` removes the room, and the Join banner disappears for all members.

## Definition of done

See the falsifiable done criteria table (`D1`–`D6`) in `specs/m8-group-calls/task.md`.

## Deliberately does NOT do

- No Admin "End call for all" or host mute-other-participants controls in v1.
- No screen sharing, call recording, breakout rooms, hand-raising, or waiting rooms.
- No server-side participant display names or group titles in `svc-calls` or push payloads (zero-plaintext invariant preserved).
- No multi-device simultaneous join from two devices of the same Account (per-Account busy lock stays 1 active call per Account; multi-device linking is M9).
- No physical-device CI gate for `@livekit/react-native` `frameCryptors` key rotation (native verification stays local/non-gating in CI per M3–M7 policy; web real-LiveKit E2EE rotation is gated in CI).

## Alternatives considered

- **Crypto-only eviction without LiveKit `removeParticipant`:** rejected (ADR 0014) because removed users would linger in the SFU room consuming one of the 32 slots and observing room presence until hanging up.
- **Fixed per-call symmetric key sent in an MLS Envelope:** rejected (ADR 0014) because it adds a round-trip for joiners and still requires key rotation on member removal.
- **Banner-only notifications for all group sizes (no VoIP ringing):** rejected (ADR 0014) because small 3–8 person groups expect phone-like ringing.

## Risks

- **LiveKit web `IndexedExternalE2EEKeyProvider` stage vs. switch separation:** in M6, both `stageKeyAtIndex` and `switchToKeyIndex` called `this.onSetEncryptionKey(material, undefined, index)`. M8 S3 must verify against real `livekit-client` 2.22.3 worker behavior whether staging a key at `index + 1` prematurely switches the local sender, and if so, stage without switching the sender until `switchToKeyIndex` runs (or document and test exact worker behavior).
- **Rapid back-to-back MLS Commits during a call:** if two Commits land within the `1500 ms` stage-then-switch window, the pending switch timer for epoch `E+1` must be superseded cleanly by `E+2` without reverting `currentKeyIndex` backwards.
- **4-browser-context Chromium WebRTC media in CI:** running 4 simultaneous headless Chromium contexts with fake video/audio capture against real LiveKit in GitHub Actions may be CPU-heavy; use `--use-fake-device-for-media-stream`, modest video resolution constraints in e2e, and pinned RTC TCP port (matching M6 `calls-stack.ts`).

## Open questions

None blocking — tiered ringing (≤ 8 VoIP ring + banner; > 8 alert push + banner), open-start/leave-keeps-alive lifecycle, immediate eviction + hybrid key rotation, single-active-call/busy-lock rules, and ≤ 8 video tile grid were confirmed on 2026-11-30.

## Next implementation step

Execute Slice S1 (`libs/contracts/proto`, `svc-messaging`, `svc-notifications`, `realtime`, `libs/client/realtime`) on a slice worktree branched off `m8/group-calls`.
