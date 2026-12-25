# M5 — Media Blobs

Status: draft (grill-deep, 2026-11-24). Parent: `specs/foundation/spec.md` (M5 line). Glossary: `CONTEXT.md`. Decisions: `docs/adr/0001`, `0003`, `0004`, `0006`, `0008`, `0011`.

## Goal

An end-to-end vertical slice for encrypted Media Blobs in 1:1 Conversations: a signed-in person sends and receives **images, voice notes, video, and generic file attachments** across iOS, Android, and web. Media is encrypted client-side with chunked streaming AEAD in `wt-crypto-core`, uploaded directly to S3-compatible object storage (SeaweedFS locally) via presigned single-PUT or resumable S3 Multipart URLs minted by `svc-media`, authorized by Conversation membership via `svc-messaging`, referenced by an E2EE pointer inside an MLS application message, and cached locally in an app-layer encrypted `MediaCache`.

## Resolved decisions

| Area | Decision |
|---|---|
| Media types | **Images, voice notes, video, and generic file attachments** all in M5. Images: client-side EXIF/metadata strip, resize/compress if oversized, inline E2EE preview thumbnail. Voice notes: record & play audio with duration + waveform amplitude array in MLS payload. Video: pick & play original up to cap (no client-side transcoding in M5), client-extracted first-frame preview thumbnail in MLS payload. Generic files: pick, upload, download, and save/open/share. |
| Encryption format (`wt-crypto-core`) | **Chunked streaming AEAD** in Rust (`wt-crypto-core` → web WASM + native uniffi, ADR 0011): 64 KiB plaintext chunks, AES-256-GCM with random 32-byte `blobKey` + 16-byte `salt`, HKDF-SHA256 per-chunk key/nonce, AAD binding `(version, chunkIndex, isFinal)` against reordering/truncation, and full ciphertext **SHA-256 digest** verified before decrypting/exposing. |
| Upload protocol & limits | **S3 single-PUT** for blobs ≤ 5 MiB; **S3 Multipart resumable uploads** (5 MiB parts, per-part presigned PUT URLs, `GetUploadStatus` resume, `Complete` / `Abort`) for blobs > 5 MiB. Size caps: **16 MB** for images & voice notes, **100 MB** for video & generic files. Per-Account daily upload quota: **1 GB/day** enforced in Valkey. |
| `svc-media` authorization & metadata | **Conversation-scoped authorization** (ADR 0011): `svc-media` (gRPC `4206`) stores opaque `conversationId` and calls `svc-messaging` `CheckMembership(conversationId, deviceId)` over internal authenticated gRPC on upload init and download URL issuance. Only the uploading `ownerDeviceId` can request part URLs, complete, or abort an upload. `svc-media` and S3 never store MIME type, filename, dimensions, or any plaintext metadata (all travel strictly inside the E2EE MLS payload). |
| Server-side TTL & cleanup | Store-and-forward only (ADR 0003): **30-day TTL** for completed blobs (matching Mailbox TTL), **24-hour TTL** for incomplete/abandoned multipart uploads. Periodic `svc-media` TTL sweep aborts expired multipart uploads, deletes expired S3 objects, and hard-deletes expired DB rows. |
| On-device media cache & download UX | **App-layer encrypted `MediaCache`** on all platforms: WebCrypto AES-GCM IndexedDB (`wisetalk-media`) on web (decrypted to in-memory `blob:` URL revoked on unmount); `SecretStore`-keyed AES-256-GCM files in app cache dir on native (decrypted on demand to a short-lived temp file cleared on background/exit). **Smart auto-download:** images and voice notes ≤ 5 MB auto-download on conversation open; video, larger images, and generic files use tap-to-download with progress + cancel/resume. |
| Platforms & CI gates | iOS, Android, web. Web Playwright 2-user E2EE media exchange (against real SeaweedFS + Postgres + Valkey + Redpanda + 7 services) and all backend/crypto integration tests gate in CI; native iOS/Android proofs captured locally and read back (same policy as M3/M4). |
| i18n & Design Tokens | Ukrainian and English for all media UI strings; zero hard-coded strings; all components built on `libs/ui/*` and Design Tokens. |

## Definition of done

See `specs/m5-media-blobs/task.md` § Done criteria (canonical checklist). Every item is a falsifiable check that can fail:

1. **Chunked AEAD correctness & tamper resistance.** Rust unit tests, web WASM tests, and native uniffi fixture tests prove round-trip across 0-byte, sub-chunk, multi-chunk, and > 5 MiB payloads; flipping any byte, reordering chunks, truncating the final chunk, or mismatching `ciphertextSha256` fails decryption cleanly.
2. **Resumable S3 Multipart & single-PUT lifecycle (`svc-media` + `edge`).** Integration tests against real Postgres, Valkey, `svc-messaging`, and SeaweedFS prove: single-PUT ≤ 5 MiB succeeds; multipart > 5 MiB supports partial upload → `GetUploadStatus` → resume remaining parts → `CompleteUpload` → download; `AbortUpload` cleans up S3 parts; exceeding size cap returns `413 BLOB_TOO_LARGE`; exceeding 1 GB/day quota returns `429 QUOTA_EXCEEDED`; TTL sweep deletes expired completed blobs (30 d) and aborts expired incomplete multipart uploads (24 h).
3. **Conversation-scoped authorization & zero metadata leakage.** A member Device of `conversationId` obtains a presigned download URL; a non-member authenticated Device (Charlie) is rejected with `403 NOT_A_MEMBER`; another Device cannot complete/abort Alice's upload (`403 FORBIDDEN`). `svc-media` DB dump, S3 object bytes/metadata, and service logs contain zero occurrences of plaintext media sentinel bytes, filename, or MIME type.
4. **2-user E2EE Media exchange (CI Playwright gate `mobile:media-e2e`).** Alice and Bob exchange an image (EXIF stripped, inline preview, auto-downloaded on Bob), a voice note (recorded/attached, playable with waveform & duration), a > 5 MiB video/file uploaded via multipart (with simulated part interruption + resume) and tap-downloaded by Bob, and a generic file attachment. Reloading restores decrypted media from encrypted `MediaCache`; raw IndexedDB holds zero plaintext sentinel bytes.
5. **Quality, licenses & security.** `nx affected -t lint test build`, `pnpm license:check`, `cargo deny check licenses`, i18n/token lint, `mobile:signup-e2e`, `mobile:chat-e2e`, `mobile:media-e2e`, and `security-review` all pass with zero open high findings.

## Deliberately does NOT do

- No client-side video transcoding or server-side media processing/thumbnailing (preserves E2EE and avoids heavy native FFmpeg builds in M5).
- No media galleries, shared-media search, albums, or multi-attachment carousel bundles in one message (one Media Blob per message in M5).
- No HTTP Range-based streaming playback of partially downloaded encrypted videos (M5 downloads & verifies the full ciphertext digest before playback).
- No cloud backup or permanent media retention beyond the 30-day store-and-forward TTL (ADR 0003).
- No Group media (M7) or multi-device media sync/history transfer (M9), though `svc-media` + MLS payloads work unchanged when M7/M9 add more member Devices.
- No malware/CSAM scanning of plaintext media (incompatible with E2EE).

## Alternatives considered

- **Blind `svc-media` with hashed `downloadToken` capability (no `conversationId`):** avoids gRPC coupling to `svc-messaging` and keeps `svc-media` completely blind to conversations, but cannot prevent a leaked token from being fetched by non-members or revoked on member removal. Rejected by owner in favour of conversation-scoped auth (ADR 0011).
- **Single-shot AES-256-GCM + single-PUT upload only:** simpler implementation, but risks mobile OOM on 100 MB files/videos and cannot resume interrupted cellular uploads. Rejected by owner in favour of chunked AEAD + S3 Multipart.
- **Images + voice notes only in M5 (defer video & generic files):** narrower scope, but leaves large-file multipart and arbitrary-file UX unproven until later milestones. Rejected by owner.
- **OS-encrypted sandbox file cache on native (no app-layer file encryption):** faster direct player streaming from disk, but weakens the uniform "no plaintext on raw storage" invariant established in M4. Rejected by owner in favour of app-layer encrypted `MediaCache`.

## Risks

- **SeaweedFS S3 Multipart & CORS behaviour in Testcontainers/browser:** SeaweedFS S3 multipart (`CreateMultipartUpload` / `UploadPart` / `ListParts` / `CompleteMultipartUpload` / `AbortMultipartUpload`) and browser CORS preflight (`PUT` with `ETag` exposed in `Access-Control-Expose-Headers`) must be verified early in S3 against the pinned `chrislusf/seaweedfs:4.48` image.
- **Browser memory on 100 MB files:** JavaScript `Uint8Array` / `Blob` chunking must stream 64 KiB AEAD chunks into 5 MiB S3 parts without duplicating the entire 100 MB buffer multiple times in RAM.
- **Native media packages & license gate:** Adding Expo media packages (`expo-image-picker`, `expo-document-picker`, `expo-audio`, `expo-video`, `expo-image-manipulator`, `expo-file-system`) for native builds must pass `pnpm license:check` and Expo SDK 57 compatibility.
- **Voice note recording codecs across browsers/platforms:** Web `MediaRecorder` emits `audio/webm;codecs=opus` (Chromium/Firefox) or `audio/mp4` (Safari); native emits `audio/m4a` (AAC). Playback must tolerate standard container/codec pairs.

## Open questions

1. None blocking — all high-impact branches (media types, chunked AEAD + multipart, conversation-scoped auth, encrypted `MediaCache` + smart auto-download, TTL & quota defaults) were resolved during grill-deep (2026-11-24).

## Next implementation step

Execute Wave 1 of `specs/m5-media-blobs/plan.md`: implement chunked streaming AEAD in `wt-crypto-core` + web WASM (S1), app-layer encrypted `MediaCache` + `StoredMessage` media schema in `libs/client/store` (S2), and `svc-messaging` `CheckMembership` + `svc-media` + `edge` `/v1/media/*` routes (S3).
