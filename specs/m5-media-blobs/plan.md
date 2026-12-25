---
status: ratified
type: build
blocked-by: [none]
size: "18–26 d (7 slices counted, owner calendar days including review; estimates, not measured)"
---

# M5 — Media Blobs: build plan

Spec: `specs/m5-media-blobs/spec.md`. Task file: `specs/m5-media-blobs/task.md`. Glossary: `CONTEXT.md`. ADRs: `0001`, `0003`, `0004`, `0006`, `0008`, `0011`. Diff base `origin/main`.

## Goal

End-to-end encrypted Media Blobs (images, voice notes, video, generic files) across iOS, Android, and web: chunked streaming AEAD in `wt-crypto-core`, presigned S3 single-PUT & resumable Multipart uploads via `svc-media` (gRPC `4206`, conversation-scoped auth via `svc-messaging`), E2EE media pointers inside MLS application messages, app-layer encrypted `MediaCache`, and chat attachment UI with Ukrainian/English i18n.

### Global constraints (verbatim from the spec)

- Media types: **images** (EXIF stripped, resized/compressed if oversized, inline E2EE preview thumbnail), **voice notes** (record & play, duration + waveform in MLS payload), **video** (pick & play original up to cap, no client-side transcoding, client-extracted first-frame thumbnail in MLS payload), and **generic files** (pick, upload, download, save/open/share).
- Encryption: **chunked streaming AEAD** in `wt-crypto-core` (AES-256-GCM, 64 KiB plaintext chunks, random 32-byte `blobKey` + 16-byte `salt`, HKDF-SHA256 per-chunk key/nonce, AAD `(version, chunkIndex_be64, isFinal_u8)`, full ciphertext SHA-256 digest verified before decrypting/exposing).
- Upload protocol & limits: single presigned PUT for blobs ≤ 5 MiB; S3 Multipart (5 MiB parts, resumable via `GetUploadStatus`, `Complete`, `Abort`) for blobs > 5 MiB. Caps: **16 MB** images & voice notes, **100 MB** video & generic files. Per-Account quota: **1 GB/day** in Valkey.
- Authorization & metadata: `svc-media` stores opaque `conversationId` and calls `svc-messaging` `CheckMembership(conversationId, deviceId)` on upload init and download URL issuance. Only uploading `ownerDeviceId` can request part URLs, complete, or abort. Zero MIME type, filename, or plaintext metadata in `svc-media` or S3.
- TTL: **30 days** for completed blobs, **24 hours** for incomplete/abandoned multipart uploads; periodic TTL sweep aborts multipart uploads, deletes S3 objects, and hard-deletes DB rows.
- Local storage & UX: app-layer encrypted `MediaCache` on web (WebCrypto AES-GCM IndexedDB, `blob:` URL revoked on unmount) and native (`SecretStore`-keyed encrypted files, short-lived temp file cleared on background/exit). Smart auto-download for images & voice notes ≤ 5 MB; tap-to-download with progress/cancel/resume for video, larger images, and generic files.
- UI text Ukrainian & English; server errors are codes; no raw token literals; `ClosingPool` / `E2eClosingPool` (never bare `new pg.Pool(`); `pnpm license:check` and `cargo deny check licenses` pass.

## Context digest

Inspected directly on `main` (`1ef1620`, 2026-11-24):
- Ports: `edge` HTTP `3105`, `svc-identity` gRPC `4201`, `svc-keys` `4202`, `svc-contacts` `4203`, `svc-messaging` `4204`, `realtime` WS/HTTP `4205`. New `svc-media` takes gRPC **`4206`** (outside Compose `4100–4119`).
- SeaweedFS S3 runs on `127.0.0.1:4104` in `infra/docker-compose.yml` (`chrislusf/seaweedfs:4.48`, path-style S3).
- `libs/client/crypto/core/Cargo.toml` pins `openmls = "=0.9.0"`, `voprf = "0.5.0"`, `rand_core = "0.6"`, `zeroize = "1"`. Adding `aes-gcm = "0.10"`, `hkdf = "0.12"`, and promoting `sha2 = "0.10"` to `[dependencies]` keeps all Rust deps MIT/Apache-2.0.
- `libs/contracts/proto/proto/wisetalk/messaging/v1/messaging.proto` defines 6 RPCs; adding `CheckMembership` is a non-breaking additive change.
- `libs/client/store/src/message-store.ts` defines `StoredMessage` and `MessageStore`; adding optional `media?: StoredMediaAttachment` is backward compatible.

## Testing seam & tiers

- **Primary acceptance seam:** Two-browser-context Playwright e2e (`apps/mobile/e2e/media.spec.ts`, target `mobile:media-e2e`) driving the built web export against real `edge`, `realtime`, `svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging`, `svc-media` + Testcontainers Postgres, Valkey, Redpanda, and SeaweedFS (`chrislusf/seaweedfs:4.48`).
- **Service integration seam:** Testcontainers Postgres + Valkey + SeaweedFS specs for `svc-media`, `svc-messaging`, and `edge`, gated in CI `integration`.
- **Device tiers (`AGENTS.md`):** Web Playwright + backend/crypto integration gate in CI; native iOS simulator and Android arm64 emulator evidence for S1b and S5/S6 captured locally and read back (non-gating in CI, matching M3/M4 policy).

## Slices

Branches: `../wisetalk-wt/m5-<slice>` on `m5/<slice>` off integration branch `m5/media-blobs`.

Waves (disjoint write sets per wave):
`(S1, S2, S3) → (S1b, S4) → S5 → S6`

---

- **Slice S1: Chunked streaming AEAD in `wt-crypto-core` + web WASM (`libs/client/crypto`).** Blocked by: None.
  - **Write set:** `libs/client/crypto/core/Cargo.toml`, `libs/client/crypto/core/Cargo.lock`, `libs/client/crypto/core/wasm/Cargo.lock`, `libs/client/crypto/module/rust/Cargo.lock`, `libs/client/crypto/core/src/{lib.rs,media.rs}`, `libs/client/crypto/core/wasm/src/lib.rs`, `libs/client/crypto/src/{crypto.ts,crypto.web.ts,media.spec.ts}`, `libs/client/crypto/fixtures/media-vectors.json`.
  - **Interfaces:**
    - Consumes: `aes-gcm`, `hkdf`, `sha2`, `rand_core`, `zeroize` in `wt-crypto-core`.
    - Produces:
      - `MEDIA_CHUNK_SIZE = 65536` (64 KiB plaintext chunks), `MEDIA_VERSION = 1`
      - `generateMediaKey(): Promise<{ blobKey: Uint8Array; salt: Uint8Array }>` (32-byte key, 16-byte salt)
      - `encryptMediaChunk(blobKey: Uint8Array, salt: Uint8Array, chunkIndex: number, isFinal: boolean, plaintext: Uint8Array): Promise<Uint8Array>`
      - `decryptMediaChunk(blobKey: Uint8Array, salt: Uint8Array, chunkIndex: number, isFinal: boolean, ciphertext: Uint8Array): Promise<Uint8Array>`
      - `encryptMediaBlob(plaintext: Uint8Array): Promise<{ blobKey: Uint8Array; salt: Uint8Array; ciphertext: Uint8Array; ciphertextSha256: Uint8Array; chunkSize: number }>` (convenience wrapper over chunked API)
      - `decryptMediaBlob(ciphertext: Uint8Array, blobKey: Uint8Array, salt: Uint8Array, expectedSha256: Uint8Array, chunkSize?: number): Promise<Uint8Array>` (verifies full SHA-256 before decrypting; throws typed `MediaIntegrityError` on digest/tag/truncation failure)
      - `sha256Incremental` / `sha256(bytes: Uint8Array): Promise<Uint8Array>` helper for streaming upload/download digest calculation.
  - **Acceptance:**
    - Given 0-byte, 100-byte, exact 64 KiB, and 150 KiB (multi-chunk) payloads, When encrypted via `encryptMediaBlob` (and via chunk-by-chunk `encryptMediaChunk`), Then `decryptMediaBlob` returns exact original bytes and outputs match `media-vectors.json`.
    - Given a valid multi-chunk ciphertext, When any byte is flipped, two chunks are swapped, or the final chunk is truncated, Then `decryptMediaBlob` / `decryptMediaChunk` rejects with `MediaIntegrityError` without returning partial plaintext.
    - Given ship build, Then `cargo test`, `cargo deny check licenses`, and `client-crypto` web WASM tests pass.
  - **Verify:** `cargo test --manifest-path libs/client/crypto/core/Cargo.toml && pnpm nx run-many -t lint test build -p client-crypto && pnpm license:check`
  - **Device tier:** Rust unit + web WASM (CI).
  - **Size:** 2–3 d.

- **Slice S2: Encrypted local `MediaCache` + `StoredMessage` media metadata (`libs/client/store`).** Blocked by: None.
  - **Write set:** `libs/client/store/src/{message-store.ts,message-store.web.ts,message-store.native.ts,message-store.native.spec.ts,media-cache.ts,media-cache.web.ts,media-cache.native.ts,media-cache.web.spec.ts,media-cache.native.spec.ts,index.ts}`.
  - **Interfaces:**
    - Consumes: web IndexedDB `wisetalk-media` with its own non-extractable WebCrypto AES-GCM `CryptoKey` (same pattern as `message-store.web.ts`); native `MediaCache` accepts an injected `MediaCipher` (wired to `client-crypto` S1b in mobile bootstrap) + `MediaFileSystem` adapter so Wave 1 runs with zero Hermes/WebCrypto coupling. `message-store.native.ts` adds a `PRAGMA user_version` `ALTER TABLE messages ADD COLUMN media_json TEXT` migration for existing M4 SQLCipher DBs.
    - Produces:
      - `StoredMediaAttachment` optional field on `StoredMessage` (`mediaKind: 'image' | 'voice' | 'video' | 'file'`, `blobId`, `mimeType`, `fileName`, `byteSize`, `ciphertextSize`, `chunkSize`, `blobKeyBase64`, `saltBase64`, `ciphertextSha256Hex`, `width?`, `height?`, `durationMs?`, `waveform?`, `thumbnailBase64?`, `transferState: 'uploading' | 'uploaded' | 'pending_download' | 'downloading' | 'ready' | 'failed'`).
      - `createMediaCache(options?): Promise<MediaCache>` with `put(blobId: string, mimeType: string, plaintext: Uint8Array): Promise<void>`, `get(blobId: string): Promise<{ mimeType: string; bytes: Uint8Array } | null>`, `has(blobId: string): Promise<boolean>`, `delete(blobId: string): Promise<void>`, `purgeTempFiles(): Promise<void>`, `clearAll(): Promise<void>` (plus LRU eviction when cache exceeds configurable byte budget, default 256 MiB).
  - **Acceptance:**
    - Given a sentinel byte sequence stored via `MediaCache.put`, When retrieved via `get`, Then exact bytes and MIME type return; when raw IndexedDB records (web) or encrypted cache files (native harness) are inspected, Then the sentinel bytes do not appear in clear text.
    - Given an existing M4 SQLCipher DB without `media_json`, When `MessageStore` opens and saves a `StoredMessage` with `media`, Then the migration upgrades cleanly and all `StoredMediaAttachment` fields round-trip intact while existing text-only messages continue to load unchanged.
    - Given cached blobs exceeding the LRU byte budget, When a new blob is stored, Then the oldest least-recently-used blob is evicted first.
  - **Verify:** `pnpm nx run-many -t lint test build -p client-store`
  - **Device tier:** Node SQLCipher/FS harness + jsdom/fake-indexeddb (CI).
  - **Size:** 2–3 d.

- **Slice S3: `svc-messaging` `CheckMembership` + `svc-media` (gRPC `4206`, S3 single-PUT & Multipart, Valkey quota, TTL sweep) + `edge` `/v1/media/*` routes.** Blocked by: None.
  - **Write set:** `libs/contracts/proto/proto/wisetalk/messaging/v1/messaging.proto`, `libs/contracts/proto/proto/wisetalk/media/v1/media.proto`, `libs/contracts/proto/src/**` (generated TS + `index.ts`), `apps/svc-messaging/src/{conversations/conversations.service.ts,messaging.grpc.ts,messaging.service.spec.ts,messaging.grpc.spec.ts}`, `apps/svc-media/**` (generated via `@wisetalk/tools:service svc-media --grpcPort 4206`), `apps/edge/src/media/{media.client.ts,media.controller.ts,media.controller.spec.ts}`, `apps/edge/src/{edge.module.ts,echo.client.ts,main.ts}`, `infra/docker-compose.yml` (bump SeaweedFS `-master.volumeSizeLimitMB=256`), `package.json`, `pnpm-lock.yaml`, `.github/workflows/ci.yml` (`integration` list).
  - **Interfaces:**
    - Consumes: `server-grpc` internal auth, `server-kernel` (`ClosingPool`, Valkey), `svc-messaging` `CheckMembership`, SeaweedFS/S3 via `@aws-sdk/client-s3` (`forcePathStyle: true`, `requestChecksumCalculation: 'WHEN_REQUIRED'`) + `@aws-sdk/s3-request-presigner`, bucket init with `PutBucketCors` (`PUT`/`GET`/`HEAD`, `ExposeHeaders: ['ETag']`), `edge` `AuthGuard`.
    - Produces:
      - `MessagingService.CheckMembership(conversationId, deviceId) → { isMember }`
      - `MediaService` gRPC (`InitUpload`, `GetUploadPartUrls`, `GetUploadStatus`, `CompleteUpload`, `AbortUpload`, `GetDownloadUrl`)
      - `edge` REST:
        - `POST /v1/media/uploads` (`{ conversationId, ciphertextSizeBytes, mediaClass: 'small' | 'large' }`) → `{ blobId, uploadMode: 'single' | 'multipart', uploadUrl?, partSizeBytes?, partCount?, expiresAt }` (caps include AEAD chunk-tag headroom: `16 MiB + 4 KiB` small, `100 MiB + 26 KiB` large; `413 BLOB_TOO_LARGE`, `429 QUOTA_EXCEEDED`, `403 NOT_A_MEMBER`; single-PUT presigned URL binds `ContentLength`)
        - `POST /v1/media/uploads/:blobId/part-urls` (`{ partNumbers: number[] }`) → `{ urls: [{ partNumber, url, expiresAt }] }`
        - `GET /v1/media/uploads/:blobId` → `{ blobId, uploadState, uploadMode, uploadedParts: [{ partNumber, etag, sizeBytes }] }`
        - `POST /v1/media/uploads/:blobId/complete` (`{ parts?: [{ partNumber, etag }] }`) → `{ blobId, expiresAt }` (verifies actual S3 size via `HeadObject` / `ListParts` sum ≤ declared & ≤ cap before completing; deletes/aborts and returns `400 SIZE_MISMATCH` / `413 BLOB_TOO_LARGE` on mismatch)
        - `DELETE /v1/media/uploads/:blobId` → `204`
        - `POST /v1/media/:blobId/download-url` → `{ downloadUrl, ciphertextSizeBytes, expiresAt }` (`403 NOT_A_MEMBER`, `404 BLOB_NOT_FOUND`, `410 BLOB_EXPIRED`)
  - **Acceptance:**
    - Given a member Device of `conversationId`, When uploading a ≤ 5 MiB blob via single-PUT and a > 5 MiB blob via 2-part Multipart (with `GetUploadStatus` queried after part 1 to prove resume), Then `CompleteUpload` succeeds and `GetDownloadUrl` returns a working presigned GET URL with exact ciphertext bytes.
    - Given a non-member authenticated Device (Charlie), When calling `InitUpload` or `GetDownloadUrl`, Then `403 NOT_A_MEMBER` is returned; when another Device tries to complete/abort Alice's upload, `403 FORBIDDEN` is returned.
    - Given a blob exceeding cap (`16 MB` small / `100 MB` large) or an Account exceeding `1 GB/day` Valkey quota, Then `413 BLOB_TOO_LARGE` / `429 QUOTA_EXCEEDED` is returned before creating S3 objects.
    - Given expired completed blobs (> 30 d) and abandoned multipart uploads (> 24 h), When TTL sweep runs, Then S3 objects are deleted, multipart uploads are aborted, and Postgres rows are hard-deleted.
  - **Verify:** `pnpm nx run-many -t lint test build -p contracts-proto svc-messaging svc-media edge && pnpm license:check`
  - **Device tier:** Backend Testcontainers (Postgres + Valkey + SeaweedFS) (CI).
  - **Size:** 4–5 d.

- **Slice S1b: Native Expo module uniffi bindings for chunked media AEAD (`libs/client/crypto/module`).** Blocked by: S1.
  - **Write set:** `libs/client/crypto/module/rust/src/lib.rs`, `libs/client/crypto/module/rust/Cargo.toml`, `libs/client/crypto/src/crypto.native.ts`, `libs/client/crypto/src/crypto.native.spec.ts`, generated uniffi bindings.
  - **Interfaces:**
    - Consumes: S1 `wt-crypto-core` media AEAD Rust API.
    - Produces: identical TypeScript surface to S1 in `crypto.native.ts`.
  - **Acceptance:**
    - Given `libs/client/crypto/fixtures/media-vectors.json`, When run through `crypto.native.ts`, Then outputs match web WASM byte-for-byte and tampered vectors throw `MediaIntegrityError`.
    - Given clean Rust check, Then `cargo deny check licenses` passes.
  - **Verify:** `pnpm nx run-many -t lint test build -p client-crypto`
  - **Device tier:** Vitest + local iOS simulator / Android arm64 emulator proof (non-gating in CI).
  - **Size:** 2 d.

- **Slice S4: Client Media API, resumable Upload/Download Manager, Preprocessors & `ChatEngine` media integration (`libs/client/api`, `libs/features/chat` domain).** Blocked by: S1, S2, S3.
  - **Write set:** `libs/client/api/src/{media.ts,media.spec.ts,index.ts}`, `libs/features/chat/src/media/{payload.ts,preprocess.ts,upload.ts,download.ts,upload.spec.ts,download.spec.ts}`, `libs/features/chat/src/{receipts.ts,engine.ts,engine.spec.ts,context.tsx,index.ts}`, `apps/mobile/src/config/chat.ts`, `apps/mobile/src/__tests__/chat-routes.test.tsx`.
  - **Interfaces:**
    - Consumes: `client-crypto` (S1), `client-store` (`MessageStore` + `MediaCache`, S2), `edge` `/v1/media/*` (S3).
    - Produces:
      - `MediaApi` (`initUpload`, `getUploadPartUrls`, `getUploadStatus`, `completeUpload`, `abortUpload`, `getDownloadUrl`, `putPresignedUrl`, `getPresignedUrl`)
      - E2EE MLS payload union in `receipts.ts` (preserving M4's `type` discriminator): `{ type: 'text', ... } | { type: 'media', messageId, media: MediaPointer, caption?, sentAt } | { type: 'receipt', ... } | { type: 'typing', ... }`
      - Streaming 5 MiB S3 part packer (slices 65,552 B AEAD chunks cleanly across 5 MiB part boundaries) and **non-blocking** S3 network I/O outside `ChatEngine.enqueue(...)` (using canonical `conv.groupId` as `svc-media`'s `conversationId` so reconciled conversations pass `CheckMembership`).
      - `ChatEngine` & `ChatEngineLike` methods: `sendMedia(conversationId, draft: MediaDraft)`, `retryMediaUpload(messageId)`, `cancelMediaUpload(messageId)`, `downloadMedia(messageId)`, `getCachedMedia(blobId)`.
  - **Acceptance:**
    - Given a > 5 MiB file whose part 2 PUT fails once, When `retryMediaUpload` runs, Then it queries `GetUploadStatus`, skips part 1, uploads only part 2, completes, sends the E2EE MLS pointer, and the receiver downloads, verifies `ciphertextSha256`, decrypts, and caches it in `MediaCache`.
    - Given an incoming image/voice message ≤ 5 MB, Then `ChatEngine` auto-downloads and decrypts it into `MediaCache` without blocking concurrent text sends/receipts; given a video or generic file, Then it stays `pending_download` until `downloadMedia(messageId)` is called.
    - Given a tampered ciphertext from S3, Then `downloadMedia` fails with `MediaIntegrityError` and writes zero bytes into `MediaCache`.
  - **Verify:** `pnpm nx run-many -t lint test build -p client-api features-chat mobile`
  - **Device tier:** Node/Vitest + Testcontainers integration (CI).
  - **Size:** 3–4 d.

- **Slice S5: Media UI components, attachment composer, voice recorder, viewers & i18n (`libs/ui/components`, `apps/ui-kit`, `libs/features/chat/src/ui`, `apps/mobile`).** Blocked by: S4.
  - **Write set:** `libs/ui/components/src/{Composer.tsx,MessageBubble.tsx,MediaAttachment.tsx,MediaAttachment.test.tsx,index.ts}`, `apps/ui-kit/src/stories/MediaAttachment.stories.tsx` + light/dark visual snapshots, `libs/features/chat/src/ui/{ChatScreen.tsx,AttachmentPicker.tsx,VoiceRecorder.tsx,MediaViewerModal.tsx,media-adapters.web.ts,media-adapters.native.ts}`, `libs/features/chat/src/i18n/{uk.ts,en.ts}`, `apps/mobile/package.json`, `pnpm-lock.yaml`.
  - **Interfaces:**
    - Consumes: `ChatEngine` media methods & reactive state (S4), `libs/ui/*` Design Tokens (`MediaAttachment` stays compliant with `ui-lint/no-direct-rn-imports` by accepting a `previewSlot?: ReactNode` prop from `features-chat/src/ui` rather than importing RN `Image`/`Modal` inside `libs/ui/components`).
    - Produces: Attachment button in `Composer` (image, video, voice note, generic file), inline image/voice/video/file bubbles with blurred preview thumbnail, upload/download progress + cancel/retry controls, voice note waveform & playback, fullscreen image/video viewer, file save/download trigger, Storybook story + light/dark snapshots, full Ukrainian & English i18n.
  - **Acceptance:**
    - Given signed-in Alice in a ChatScreen, When she attaches an image, records a voice note, attaches a video, or attaches a generic file, Then progress renders, bubbles display type-appropriate controls (`VoiceNotePlayer`, `ImageAttachment`, `VideoAttachment`, `FileAttachment`), and tap-to-download triggers `downloadMedia`.
    - Given i18n, Design Token, `ui-lint/no-direct-rn-imports`, `ui-kit:coverage`, and `ui-kit:snapshot` checks, Then all pass with zero violations.
  - **Verify:** `pnpm nx run-many -t lint test build -p ui-components features-chat mobile && pnpm nx run ui-kit:coverage && pnpm nx run ui-kit:snapshot && pnpm license:check`
  - **Device tier:** Web + React Native Testing Library + Storybook snapshots (CI); visual check on web/sim.
  - **Size:** 3–4 d.

- **Slice S6: 2-user Playwright E2EE Media gate (`mobile:media-e2e`), SeaweedFS stack, leak sweep & security review.** Blocked by: S1b, S5.
  - **Write set:** `apps/mobile/e2e/{media-stack.ts,media.config.ts,media.global-setup.ts,media.spec.ts}`, `apps/mobile/project.json` (`media-e2e` target), `tools/scripts/leak-sweep.sh`, `.github/workflows/ci.yml` (`web-e2e` job), `specs/m5-media-blobs/handoff.md`.
  - **Interfaces:**
    - Consumes: built `mobile` web export, all 7 backend services (`edge`, `realtime`, `svc-identity`, `svc-keys`, `svc-contacts`, `svc-messaging`, `svc-media`), Testcontainers Postgres/Valkey/Redpanda/SeaweedFS.
    - Produces: CI-gated `mobile:media-e2e` proving DoD 1–5 end to end, leak-sweep assertions over S3 bytes + `svc-media` DB + 7 service logs + raw IndexedDB, and closed `security-review` with zero open high findings.
  - **Acceptance:**
    - Given two browser contexts (Alice and Bob) + unauthorized Charlie against the real 7-service + SeaweedFS stack, Then image (EXIF stripped + auto-download), voice note (playable), > 5 MiB multipart file/video (interrupted part resumed + tap-to-download), and generic file all decrypt end to end; Charlie gets `403 NOT_A_MEMBER`; reload restores media from encrypted `MediaCache`; S3 object bytes, `svc-media` DB, service logs, and raw IndexedDB hold zero plaintext sentinels/filenames/MIME types.
    - Given `mobile:signup-e2e`, `mobile:chat-e2e`, `mobile:media-e2e`, `nx run-many -t lint test build`, `pnpm license:check`, `cargo deny check licenses`, and `security-review`, Then all pass with zero open high findings.
  - **Verify:** `CI=true NX_DAEMON=false pnpm nx run mobile:media-e2e --skip-nx-cache && CI=true NX_DAEMON=false pnpm nx run mobile:chat-e2e --skip-nx-cache && pnpm nx run-many -t lint test build && pnpm license:check`
  - **Device tier:** Web Playwright + SeaweedFS (CI gate); native iOS simulator + Android arm64 emulator (local non-gating evidence).
  - **Size:** 2–3 d.

## Progress ledger

- 2026-11-24 — Plan ratified by owner on `m5/media-blobs`; starting Wave 1 (`S1`, `S2`, `S3`).
- 2026-11-24 — Wave 1 (`S1` `0abe2f7`, `S2` `57b478c`, `S3` `68f25f0`) merged into `m5/media-blobs` and verified (27/27 Nx tasks green across `client-crypto`, `client-store`, `contracts-proto`, `svc-messaging`, `svc-media`, `edge` + `pnpm license:check` + 0 bare `pg.Pool`). Starting Wave 2 (`S1b`, `S4`).
- 2026-11-24 — Wave 2 (`S1b` `288ce81`, `S4` `e4035cf`) merged into `m5/media-blobs`, unified `typescript: '5.9.3'` override in `pnpm-workspace.yaml` so `mobile:test` is 11/11 suites (61/61 tests) green alongside `client-crypto`, `client-api`, `features-chat`. Starting Wave 3 (`S5`).
- 2026-11-24 — Wave 3 (`S5` `35ef269`) merged into `m5/media-blobs` and verified (`ui-components`, `features-chat`, `mobile` lint/test/build + `ui-kit:coverage` 23/23 + `ui-kit:snapshot` 163/163 + `pnpm license:check`). Starting Wave 4 (`S6`).
- 2026-11-24 — Wave 4 (`S6` `fd3705b`) merged into `m5/media-blobs`; all 7 M5 slices (`S1`, `S1b`, `S2`, `S3`, `S4`, `S5`, `S6`) integrated, independent code & security review completed with both HIGH findings and 2 MEDIUM findings fixed (`UploadPart` `ContentLength` binding, native `MediaCache` + web preprocessor wiring, `completeUpload`/`ttl-cleanup` TOCTOU guards, `resendMessagesIntoGroup` + `retryMediaUpload` fallback, `MediaViewerModal` StrictMode fix, `.gitleaks.toml` test-fixture allowlist). All gates green.
