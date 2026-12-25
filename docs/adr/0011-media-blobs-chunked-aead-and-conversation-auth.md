# 0011 — Media Blobs: chunked streaming AEAD, S3 Multipart uploads, and conversation-scoped download auth

## Context
WiseTalk M5 adds end-to-end encrypted Media Blobs (images, voice notes, video, and generic files up to 100 MB) on top of M4's MLS 1:1 messaging. Object storage runs on SeaweedFS locally (`infra/docker-compose.yml`), Cloudflare R2 in beta, and AWS S3 at launch (`0006`). Two design pressures collide:
1. Video and generic files up to 100 MB cannot safely be encrypted/decrypted in a single contiguous memory buffer on mobile devices or uploaded reliably over flaky cellular networks without resumable chunked transfers.
2. Unlike text Envelopes (which `svc-messaging` routes and deletes on ack), Media Blobs sit in S3 for up to 30 days (`0003`) and are fetched directly via presigned URLs. Relying only on an unguessable `blobId` leaves ciphertext fetchable by any authenticated user if a `blobId` leaks into logs or URLs.

## Decision
- **Chunked streaming AEAD in `wt-crypto-core`:** Media Blobs are encrypted in fixed **64 KiB plaintext chunks** using **AES-256-GCM** with a random 32-byte per-blob master key (`blobKey`) and random 16-byte `salt` (no plaintext header in the S3 object — S3 stores pure concatenated ciphertext chunks). Per-chunk 32-byte key and 12-byte nonce are derived via **HKDF-SHA256** (`info = "wisetalk-media-v1" || chunkIndex_be64`); AAD binds `(version=1, chunkIndex_be64, isFinal_u8)` to prevent chunk reordering, splicing, or truncation. The sender computes the **SHA-256 digest of the full ciphertext** and delivers `(blobId, blobKey, salt, ciphertextSha256, ciphertextSize, chunkSize, mimeType, fileName, dimensions/duration/waveform, inlinePreviewThumbnail)` strictly inside the E2EE MLS message payload. Receivers verify `ciphertextSha256` before exposing decrypted output.
- **S3 single-PUT + Multipart resumable uploads:** `svc-media` issues a single presigned PUT URL (bound to `ContentLength`) for blobs whose ciphertext is ≤ 5 MiB (respecting S3/R2/SeaweedFS's 5 MiB minimum multipart part size) and orchestrates **S3 Multipart uploads** (5 MiB parts, per-part presigned PUT URLs, `GetUploadStatus` resume, `CompleteMultipartUpload`, `AbortMultipartUpload`) for blobs > 5 MiB up to 100 MiB plaintext (+ AEAD chunk-tag headroom). `CompleteUpload` verifies actual S3 bytes via `HeadObject` / `ListParts` against the declared size and cap before marking the blob ready.
- **Conversation-scoped authorization:** `svc-media` stores the opaque `conversationId` alongside `(blobId, ownerAccountId, ownerDeviceId, s3Key, sizeBytes, uploadState, s3UploadId, createdAt, expiresAt)` and calls `svc-messaging` `CheckMembership(conversationId, deviceId)` over internal authenticated gRPC before initializing an upload or issuing a presigned GET URL. `svc-media` and S3 object metadata never store MIME type, filename, or any plaintext attachment metadata.

## Consequences
- We accept storing opaque `conversationId` in `svc-media` and a synchronous internal gRPC hop to `svc-messaging` on upload init and download URL issuance in exchange for preventing any non-member Device from downloading ciphertext even if a `blobId` leaks.
- Shared Rust crypto in `wt-crypto-core` (`aes-gcm`, `hkdf`, `sha2`, all dual MIT/Apache-2.0) guarantees identical framing across iOS, Android (uniffi), and web (WASM) and bounds memory usage on large videos/files.
- S3 Multipart requires tracking in-progress uploads in `svc-media` and running a 24-hour TTL abort sweep so abandoned multipart uploads do not leak object storage quota.
- Forwarding an existing Media Blob to a different Conversation requires re-encrypting and re-uploading under the target `conversationId` (consistent with E2EE forward-isolation and conversation-scoped auth).

## Alternatives
- **Blind `svc-media` + hashed `downloadToken` capability:** zero coupling to `svc-messaging` and no `conversationId` stored in `svc-media`, but a leaked capability still permits download by non-members and cannot automatically revoke access when a Device is removed from a Conversation (M7/M9). Rejected in favour of conversation-scoped membership enforcement.
- **Single-shot AES-256-GCM + single-PUT only:** simpler protocol with no multipart state, but risks mobile OOM on 100 MB video/files and forces full re-upload on mobile network drops. Rejected.

Status: accepted (2026-11-24)
