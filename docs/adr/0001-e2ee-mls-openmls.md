# 0001 — End-to-end encryption with MLS (OpenMLS)

## Context
WiseTalk is a closed-source real product with E2EE from v1, Groups and multi-device. Checked 2026-10-02: `@signalapp/libsignal-client` 0.103.0 is `AGPL-3.0-only`, is Node-only (no React Native or WASM bridge), and its README says use outside Signal is unsupported. OpenMLS is MIT.

## Decision
- Messaging E2EE uses MLS (RFC 9420) through OpenMLS (Rust), pinned to one version.
- Mobile: our own Expo module wrapping OpenMLS via uniffi (iOS/Android). Web: an OpenMLS WASM build. One Rust core, one test-vector suite across all three.
- Every Conversation, including 1:1, is an MLS group whose members are Devices, so a Linked Device is just another member.
- The server is the MLS Delivery Service: it stores KeyPackages and orders Commits per Conversation, and sees only ciphertext.
- Call media keys for LiveKit E2EE come from the Conversation's MLS exporter secret, so they rotate with membership.

## Consequences
- License-safe for a closed product; groups and multi-device are native to the protocol.
- We own a native module and a WASM build (CI for Rust targets, binary size, Hermes interop).
- MLS needs strict Commit ordering per group; `svc-messaging` must serialize Commits per Conversation.
- Less deployment history in consumer messengers than the Signal protocol, so the M0 spike and an external crypto review before launch are mandatory.

## Alternatives
- libsignal with the app open-sourced under AGPL: battle-tested, but forces source publication and still needs custom bindings. Rejected.
- ts-mls (pure TS, MIT): no native module, but Hermes/WebCrypto compatibility is unverified and it's younger. Kept as the fallback if the uniffi module fails M0.

Status: accepted (2026-10-02). The closed-source premise is replaced by ADR 0017 (2026-12-25).
