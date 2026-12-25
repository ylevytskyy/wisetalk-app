# M5 handoff (updated 2026-11-24, after Slice S6)

Read first: `plan.md` (progress ledger at the bottom), `spec.md`, this file. User language: Ukrainian. Rules: global CLAUDE.md / `AGENTS.md` (verify by rerun, never push or merge directly to `main`).

## State
- M5 slices S1–S6 implemented on `m5/media-blobs` (S6 on `m5/s6`):
  - **S1 (`0abe2f7`):** Rust `wt-crypto-core` + web WASM chunked streaming AEAD (`MEDIA_CHUNK_SIZE = 65_536`, `MEDIA_VERSION = 1`, AES-256-GCM with HKDF-SHA256 per-chunk key/nonce, AAD `(version, chunkIndex_be64, isFinal_u8)`, full ciphertext SHA-256 verification before decryption, `MediaIntegrityError`) and deterministic test vectors (`libs/client/crypto/fixtures/media-vectors.json`).
  - **S1b (`288ce81`):** Native Expo module uniffi bindings for chunked media AEAD (`libs/client/crypto/src/crypto.native.ts`, `libs/client/crypto/module/rust`).
  - **S2 (`57b478c`):** App-layer encrypted `MediaCache` (`libs/client/store/src/media-cache.{web,native}.ts` — WebCrypto AES-GCM-256 IndexedDB `wisetalk-media` on web, cipher+FS encrypted files on native, 256 MiB LRU eviction) and `StoredMediaAttachment` on `StoredMessage` with SQLCipher `media_json` migration.
  - **S3 (`68f25f0`):** `svc-messaging` `CheckMembership(conversationId, deviceId)`, `svc-media` (gRPC `4206`, single-PUT ≤ 5 MiB & resumable 5 MiB S3 Multipart against SeaweedFS `chrislusf/seaweedfs:4.48`, Valkey `1 GB/day` per-Account quota, 30 d / 24 h TTL sweep, zero MIME/filename columns), and `edge` `/v1/media/*` REST routes.
  - **S4 (`e4035cf`):** `libs/client/api` `MediaApi` (`createMediaApi`), streaming 5 MiB part packer & resumable `MediaUploadManager`, `MediaDownloadManager` with smart auto-download (images & voice ≤ 5 MiB) and integrity verification, pure JPEG EXIF/APP1 stripper (`stripJpegMetadata`), and `ChatEngine` media integration running S3 I/O outside `enqueue(...)`.
  - **S5 (`35ef269`):** Tokenized `MediaAttachment` component (`libs/ui/components`, Storybook story + 163/163 light/dark snapshots), `AttachmentPicker`, `VoiceRecorder`, `MediaViewerModal`, `ChatScreen` media wiring, and full Ukrainian/English i18n.
  - **S6 (`m5/s6`):**
    - Full 7-service + 4-Testcontainers (`postgres:18.6`, `valkey/valkey:9.0.6`, `redpandadata/redpanda:v26.2.3`, `chrislusf/seaweedfs:4.48`) 2-user + unauthorized 3rd-user Chromium Playwright gate `mobile:media-e2e` (`apps/mobile/e2e/{media-stack.ts,media.config.ts,media.global-setup.ts,media.spec.ts}`), wired into `apps/mobile/project.json` and `.github/workflows/ci.yml` (`web-e2e` job).
    - Proves end-to-end: EXIF-stripped JPEG upload & auto-download (`EXIF_SENTINEL_SECRET_999` absent from Bob's decrypted bytes), voice note auto-download & playback, > 5 MiB Multipart upload with simulated part-2 failure + resume via `GetUploadStatus` (part 1 not re-uploaded) + tap-to-download on Bob, unauthorized 3rd user Charlie rejected with HTTP `403 NOT_A_MEMBER`, reload persistence from encrypted `MediaCache` with 0 S3 GETs, and zero-leak sweep across raw IndexedDB (`wisetalk-messages`, `wisetalk-media`), raw SeaweedFS S3 object bytes, Postgres `media.media_blobs`, and all 7 service logs.
    - Real Chromium E2E uncovered and fixed two integration bugs:
      1. Metro self-import cycle in `libs/client/crypto/src/crypto.{web,native}.ts` (re-exporting `MEDIA_CHUNK_SIZE` / error classes from `./crypto` caused `RangeError: Maximum call stack size exceeded` in Metro web/native bundles) — fixed by extracting platform-neutral `libs/client/crypto/src/crypto-types.ts`.
      2. `MediaApi.getDownloadUrl` (`libs/client/api/src/media.ts`) sent `POST /v1/media/:blobId/download-url` without a JSON body, triggering HTTP `415` from `edge`'s `content-type: application/json` enforcement — fixed by sending `{}`.

## Verified commands (EXEC on `m5/s6`)
- `CI=true NX_DAEMON=false pnpm nx run mobile:media-e2e --skip-nx-cache` — pass (17 dependent builds + 7-service/4-Testcontainer Chromium e2e passed).
- `git grep -n "new pg.Pool(" -- apps/ libs/ tools/plugin/` — 0 matches (`ClosingPool` / `E2eClosingPool` used everywhere).
- `CI=true NX_DAEMON=false pnpm nx run-many -t lint test -p client-crypto client-api mobile --parallel=1 --skip-nx-cache` — pass.

## Open / unverified
- Safari/WebKit and Firefox browser runs (CI gates on Chromium).
- Physical iOS and Android devices; native arm64 Android / iOS binary cross-compile and local simulator/emulator visual media runs (deferred to local native verification pass, matching M3/M4 policy).
- M5 security-review pass and M4 regression rerun (`mobile:chat-e2e`, `mobile:signup-e2e`, full `nx run-many -t lint test build`) on integration branch `m5/media-blobs` before merging to `main`.

## Gotchas
- `svc-media` calls `svc-messaging` `CheckMembership` over authenticated internal gRPC and therefore requires `INTERNAL_AUTH_SIGNING_KEY` + `INTERNAL_AUTH_KID` alongside `INTERNAL_AUTH_PUBLIC_KEYS`.
- `edge` requires `MEDIA_GRPC_ADDRESS` pointing to `svc-media` and enforces `content-type: application/json` on all `POST` endpoints (including bodyless actions like `POST /v1/media/:blobId/download-url`, which must send `{}`).
- Metro resolves extensionless `./crypto` inside `crypto.web.ts` / `crypto.native.ts` back to the platform file itself; shared runtime constants and error classes must live in a platform-neutral file (`crypto-types.ts`) with no `.web`/`.native` siblings.
- SeaweedFS Testcontainer (`chrislusf/seaweedfs:4.48`) needs `-master.volumeSizeLimitMB=256` and `PutBucketCors` (`PUT`/`GET`/`HEAD`, `ExposeHeaders: ['ETag']`) so browser presigned multipart uploads can read part `ETag` headers across origins.
- Expo Router's web Stack keeps previous screens mounted in the DOM; scope Playwright locators to `getByTestId('chat-screen')` / `getByTestId('chat-composer')` / `getByTestId('chat-messages')`.
- Never set `CI=1` for Metro; always use `expo export --platform web` for web e2e. Always use `ClosingPool` / `E2eClosingPool` (never bare `new pg.Pool(`).

## Next milestone
- **M6 — Voice & Video Calls** (or next planned milestone on `main` after `m5/media-blobs` security review and merge).
