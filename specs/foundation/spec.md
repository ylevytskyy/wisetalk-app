# WiseTalk — Foundation spec

Status: draft (grill-deep, 2026-10-02). Glossary: `CONTEXT.md`. Decisions: `docs/adr/`.

## Goal

A real-product, end-to-end encrypted messenger with voice/video calls, comparable to WhatsApp/Viber, built as an Nx monorepo: an Expo app (iOS, Android, web), NestJS microservices, and a shared design system.

## Resolved decisions

| Area | Decision | ADR |
|---|---|---|
| Purpose | Real product: store release, real users | — |
| Encryption | E2EE from v1: MLS (RFC 9420) via OpenMLS for messages; LiveKit E2EE for calls, keyed from the MLS exporter secret | 0001 |
| Identity | Phone number + one-time code via Telegram Gateway → TurboSMS → Twilio Verify; privacy-preserving Contact Discovery | 0002 |
| History | Store-and-forward: server Mailbox deletes Envelopes on ack; history lives on Devices | 0003 |
| Backend | NestJS microservices from day one | 0004 |
| Transport | Kafka for async events, gRPC between services, REST + WebSocket at the edge | 0004 |
| Monorepo | Nx + pnpm; module boundaries enforced by tags | 0005 |
| Infra | Dev/staging/closed beta: Oracle OKE free (Redpanda + Valkey in-cluster, Neon Postgres, Cloudflare R2, LiveKit Build). Public launch: AWS Frankfurt. Cloud-neutral Helm; Docker Compose locally | 0006 |
| Design system | Unistyles 3 + typed Design Tokens, Storybook RN; tokens derived in-house (no Figma) | 0007 |
| Devices | Primary phone + Linked tablet + web client from the same Expo app | — |
| Limits | Group ≤ 256 Accounts; ≤ 4 Linked Devices per Account (so ≤ 1,280 MLS members per Conversation); Group Call ≤ 32 participants, ≤ 8 video tiles on screen | — |
| Launch market | Ukraine (+380); UI in Ukrainian and English | — |
| Registration lock | v1, opt-in PIN prompted after sign-up; re-registration needs SMS code + PIN; lock lapses after 7 days of account inactivity; PIN stored as Argon2id hash with strict attempt limits | — |

## v1 scope

1. 1:1 chat: text, images, video, voice notes, delivered/read Receipts, typing, presence.
2. 1:1 voice/video Calls with incoming-call UI when the app is killed (CallKit/PushKit on iOS, Core-Telecom on Android; expo-callkit-telecom, fallback react-native-callkeep).
3. Group chat: members, Admins, encrypted group messaging, group media.
4. Group Calls (LiveKit SFU, E2EE).
5. Multi-device: QR linking, Linked tablet + web, history transfer from the Primary Device.

## Architecture

### Repository layout (Nx)

```
apps/
  mobile/               Expo (Router) app: iOS, Android, web
  ui-kit/               Storybook host for the design system: web Storybook plus a built RN entry (on-device run deferred, owner chose web snapshots)
  edge/                 NestJS BFF: public REST, auth guard, rate limits
  realtime/             NestJS WebSocket gateway: Device connections, Envelope delivery, presence
  svc-identity/         Accounts, one-time codes (provider chain), Registration Lock, Devices, sessions, device linking
  svc-keys/             KeyPackages (MLS)
  svc-messaging/        MLS Delivery Service: Commit ordering per Conversation, Envelope fan-out, Mailbox
  svc-groups/           Groups, membership, Admins
  svc-media/            Presigned upload/download for Media Blobs, TTL cleanup
  svc-calls/            Call state, Call Invites, LiveKit token minting
  svc-notifications/    APNs / FCM / VoIP push
  svc-contacts/         Contact Discovery
libs/
  ui/tokens  ui/theme  ui/primitives  ui/components      design system
  client/crypto (Expo module: OpenMLS via uniffi; web: OpenMLS WASM)  client/store  client/api  client/realtime  client/calls
  features/{auth,chat,calls,groups,devices,settings}    app feature slices
  contracts/proto       gRPC + Kafka event schemas (single source of truth)
  contracts/api         OpenAPI-generated REST client + DTOs
  server/{kernel,auth,kafka,grpc,observability,testing}
infra/  terraform/ helm/ docker-compose.yml
```

Nx tags enforce: `type:app|feature|ui|data|util|contract`, `scope:client|server|shared`. Services never import another service's code; they share only `libs/contracts/*`.

### Service rules

- Each service owns its Postgres schema (database-per-service, logical); no cross-service SQL.
- Async: Kafka topics with versioned schemas from `libs/contracts/proto`; transactional outbox per service; consumers idempotent.
- Sync: gRPC only where a caller needs an answer now (e.g. `edge` → `svc-identity` auth check).
- Online delivery path: `svc-messaging` → Redis pub/sub routed by Device connection → `realtime`. Kafka carries the durable event log, not the latency-critical hop.
- Observability: OpenTelemetry traces across HTTP, gRPC and Kafka; structured logs that never contain ciphertext, keys, phone numbers in clear, or OTPs.

### Client

- Expo Router, New Architecture, dev builds (no Expo Go).
- TanStack Query (server state), Zustand (UI state), encrypted on-device store (op-sqlite + SQLCipher + Drizzle) for history and session state. _Assumption, not yet verified on web._
- Feature slices depend on `libs/client/*` and `libs/ui/*`, never on each other.

### Design system

- `ui/tokens`: color (light/dark, semantic aliases), spacing, typography, radius, elevation, motion. No raw literals in components (lint rule).
- `ui/primitives`: Box, Stack, Text, Icon, Pressable, Input, Avatar, Badge, Divider, Sheet.
- `ui/components`: MessageBubble, MessageList row, Composer, ConversationListItem, CallControls, ParticipantTile, IncomingCallScreen, ReceiptTicks, TypingIndicator.
- Each component ships a Storybook story and a visual snapshot.

## Definition of done (v1)

Each item is a check that can fail.

1. Two Accounts on two physical phones exchange text, image and voice note; the server Mailbox table holds zero rows for those Envelopes after both Devices ack, and a DB dump contains no plaintext message body (grep for a known sentinel string returns nothing).
2. A 1:1 video Call rings a killed-state iPhone and Android phone via VoIP push and connects in under 5 s on Wi-Fi; LiveKit E2EE is on (a third participant without the key receives undecodable frames).
3. A Group of 8 exchanges messages and a Group Call with 4 video participants; removing a member makes later messages undecryptable for that member's Devices.
4. Linking a web client by QR shows the last 30 days of history from the Primary Device; unlinking revokes it (new messages no longer reach it).
5. `nx affected -t lint test build` is green in CI; `enforce-module-boundaries` has zero violations.
6. Every `ui/components` item has a story and a passing visual snapshot in light and dark.
7. Load test: 10k concurrent WebSocket Devices on one `realtime` replica pool, p95 Envelope delivery < 300 ms online-to-online.
8. Security review (secrets, deps, auth, OTP abuse) closed with no open high findings.

## Milestones

- **M0 — Spikes (de-risk before scaffolding features):** OpenMLS Expo module (uniffi) + WASM exchanging one message across iOS/Android/web; LiveKit E2EE on RN; VoIP push incoming call on Expo dev build. Each ends in a go/no-go note.
- **M1 — Platform skeleton:** Nx workspace, Docker Compose (Postgres, Redis, Kafka, SeaweedFS (S3 API; MinIO repo archived), LiveKit dev), service template with outbox/gRPC/OTel, CI.
- **M2 — Design system:** tokens, primitives, core components, Storybook.
- **M3 — Identity + Devices:** OTP signup, registration-lock PIN, Device registration, KeyPackages.
- **M4 — 1:1 messaging (E2EE) + Receipts + presence.**
- **M5 — Media Blobs.**
- **M6 — 1:1 Calls + VoIP push.**
- **M7 — Groups.**
- **M8 — Group Calls.**
- **M9 — Multi-device + web + history transfer.**
- **M10 — Hardening:** load test, security review, store submission.

## Deliberately does NOT do (v1)

- No server-side message history or server-side search.
- No message backups to cloud (encrypted export is post-v1).
- No desktop native shell (Electron/Tauri); web covers desktop.
- No channels/broadcast, stories/status, payments, bots, stickers marketplace.
- No usernames; phone number is the only identifier.
- No self-hosted LiveKit in v1.
- No admin/moderation console beyond abuse reporting stored for later review.

## Alternatives considered

- **Modular monolith with 3 process roles** (api / realtime / workers, Redis Streams bus): lower ops cost and faster to ship; rejected by the owner in favour of microservices from day one.
- **NATS JetStream** instead of Kafka: lighter local loop; rejected in favour of Kafka's ecosystem and scale story.
- **Server-side encrypted history** (Telegram-style): rejected; needs a wide-column store and per-message key distribution.
- **NativeWind / Tamagui** for the design system: rejected for weaker typed theming (NativeWind) and lock-in (Tamagui).
- **Username identity**: rejected; phone-number discovery is the expected UX for this product class.
- **libsignal (Signal protocol)**: rejected; AGPL-3.0-only and no RN/web bindings (ADR 0001).

## Risks

- **Scope vs. team size:** microservices + Kafka + E2EE + multi-device + group calls in v1 is a large surface for a small team. M0 spikes and milestone gates exist to surface slippage early.
- **Crypto core:** custom OpenMLS uniffi module + WASM build is new work; fallback ts-mls. External crypto review required before launch.
- **LiveKit RN E2EE is marked `@experimental`** in `@livekit/react-native` 3.0.0 (unverified beyond source annotations).
- **expo-callkit-telecom is pre-1.0** (0.5.0); fallback react-native-callkeep has open New Architecture issues.
- **Multi-device fan-out:** each message is delivered as one Envelope per member Device; Group size × Devices bounds delivery cost and Commit size.
- **SMS toll fraud / SIM swap:** rate limits per number/IP/device, Twilio Geo Permissions limited to served countries, Registration Lock.
- **TurboSMS sender-name registration can take up to 3 weeks** (research figure) — start it before M3.
- **Free tier capacity:** 2 OCPU / 12 GB for the whole cluster; load tests must run on AWS.
- **Ukraine data law:** Law No. 2297-VI applies; 'particular risk' processing must be notified to the Ombudsman within 30 working days; EU hosting allowed (research, not legal advice).

## Open questions

1. Is the OKE Basic control plane free? (confirm on Oracle's console before M1 infra work)

## Next implementation step

Run M0: an Expo module wrapping OpenMLS via uniffi, plus its WASM build, that creates a 3-Device MLS group across iOS, Android and web and decrypts one message on each.
