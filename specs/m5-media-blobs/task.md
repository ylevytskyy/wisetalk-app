# M5 — Media Blobs: Task File

Spec: `specs/m5-media-blobs/spec.md` | Plan: `specs/m5-media-blobs/plan.md` | ADR: `docs/adr/0011-media-blobs-chunked-aead-and-conversation-auth.md`
Branch: `m5/media-blobs` (worktree `../wisetalk-wt/m5-media-blobs`, diff base `origin/main`)

## Goal

Ship end-to-end encrypted Media Blobs (images, voice notes, video, generic files) across backend (`svc-media`, `svc-messaging`, `edge`), shared crypto (`wt-crypto-core` WASM + native uniffi), encrypted local storage (`MediaCache` + `MessageStore`), client media pipeline (`client-api`, `features-chat`), and UI (`ui/components`, `features-chat/ui`, `mobile`), verified by a 2-user Playwright e2e gate against real SeaweedFS.

## Inventory (existing code modified)

| Existing file / surface | Preserved contract | Change in M5 |
|---|---|---|
| `libs/client/crypto/src/{crypto.ts,crypto.web.ts,crypto.native.ts}` | All M3/M4 Device, KeyPackage, MLS, OPRF exports unchanged | Add chunked media AEAD encrypt/decrypt exports |
| `libs/client/store/src/{message-store.ts,message-store.web.ts,message-store.native.ts}` | All M4 text message persistence & pre-Welcome buffer behavior unchanged | Add optional `media` attachment field on `StoredMessage` (backward compatible with existing rows) |
| `libs/contracts/proto/proto/wisetalk/messaging/v1/messaging.proto` & `apps/svc-messaging` | All 6 existing `MessagingService` RPCs unchanged | Add `CheckMembership(conversationId, deviceId)` RPC |
| `apps/edge/src/edge.module.ts` | All M3/M4 routes unchanged | Register `MediaModule` (`/v1/media/*`) |
| `libs/client/api/src/index.ts` | All M3/M4 API clients unchanged | Export `MediaApi` |
| `libs/features/chat/src/{engine.ts,ui/ChatScreen.tsx}` | All M4 text, receipts, typing, presence behavior unchanged | Add `media` MLS payload kind, upload/download/cache flows, attachment composer & media bubbles |
| `libs/ui/components/src/{Composer.tsx,MessageBubble.tsx}` | Existing props & visual snapshots preserved | Optional attachment action slot / media body support |
| `.github/workflows/ci.yml` | Existing `integration` and `web-e2e` gates preserved | Add `svc-media` to `integration`, add `mobile:media-e2e` to `web-e2e` |

## Done criteria

| # | Criterion | Status | Evidence (EXEC / CODE / INFER) |
|---|---|---|---|
| D1 | Chunked AEAD round-trip (0 B, sub-chunk, multi-chunk, > 5 MiB) + tamper/reorder/truncation/digest-mismatch rejection in Rust, web WASM, and native uniffi | Done | EXEC: `client-crypto:test` (Rust + web WASM + native uniffi `surface.rs` & `crypto.native.spec.ts` against `media-vectors.json`) passed on Wave 2 merge |
| D2 | `svc-media` + `edge` integration tests against Postgres, Valkey, `svc-messaging`, SeaweedFS: single-PUT ≤ 5 MiB, multipart > 5 MiB with resume (`GetUploadStatus`), `AbortUpload`, size cap (`413`), 1 GB/day quota (`429`), 30 d / 24 h TTL sweep | Done | EXEC: `svc-media:test`, `svc-messaging:test`, `edge:test` passed against Testcontainers Postgres + Valkey + SeaweedFS 4.48 |
| D3 | Conversation-scoped auth: member downloads succeed, non-member gets `403 NOT_A_MEMBER`, non-owner upload mutation gets `403`; zero plaintext sentinel/filename/MIME in S3 object, `svc-media` DB, or logs | Done | EXEC: `svc-media:test`, `edge:test`, and `mobile:media-e2e` passed (Charlie `403 NOT_A_MEMBER`, `FORBIDDEN` 403, zero plaintext sentinel/filename/MIME across S3, Postgres `media.media_blobs`, 7 service logs, and raw IndexedDB) |
| D4 | `MediaCache` encrypted persistence on web (IndexedDB) & native (encrypted file harness) + `StoredMessage` media round-trip; zero plaintext sentinel in raw storage | Done | EXEC: `client-store:test` passed (`media-cache.web.spec.ts`, `media-cache.native.spec.ts`, M4→M5 SQLCipher migration test) + `mobile:media-e2e` reload restored with 0 S3 GETs |
| D5 | 2-user Playwright e2e (`mobile:media-e2e`) exchanges image (EXIF-stripped + auto-downloaded), voice note, > 5 MiB multipart video/file (with interrupted-part resume + tap-to-download), and generic file; reload restores from encrypted `MediaCache` | Done | EXEC: `mobile:media-e2e` passed against real 7-service + 4-Testcontainers (`Postgres`, `Valkey`, `Redpanda`, `SeaweedFS 4.48`) stack |
| D6 | M3/M4 regression gates (`mobile:signup-e2e`, `mobile:chat-e2e`), `nx affected -t lint test build`, `pnpm license:check`, `cargo deny check licenses`, and `security-review` pass with 0 open high findings | Done | EXEC: `mobile:signup-e2e` (5/5), `mobile:chat-e2e`, `mobile:media-e2e`, `ui-kit:{test,coverage,snapshot}`, `svc-media`, `features-chat`, `mobile`, `pnpm license:check`, `gitleaks`, and independent code/security review all closed with 0 open HIGH/CRITICAL findings |

## Open items / follow-ups

- Native iOS simulator & Android arm64 emulator local visual/crypto proof (non-gating in CI, per M3/M4 policy).
