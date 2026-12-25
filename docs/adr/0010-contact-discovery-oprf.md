# 0010 — Privacy-preserving Contact Discovery via OPRF (RFC 9497)

## Context
WiseTalk uses phone numbers as the sole Account identifier (`0002`) and launches in Ukraine (`+380`), a relatively small number space (~10⁸ numbers). Plain or truncated client-side SHA-256 hashes of phone numbers can be reversed by a compromised server or passive DB dump via a straightforward dictionary attack. At the same time, Oracle OKE free-tier hosting (`0006`) has no confidential-computing enclaves (SGX/Nitro), and the app already ships a shared Rust crypto core (`wt-crypto-core`) across iOS, Android (uniffi), and web (WASM).

## Decision
- `svc-contacts` implements **OPRF (RFC 9497, `ristretto255-SHA512`)** in `wt-crypto-core` (client) and `svc-contacts` (server).
- On signup/registration, `svc-identity` publishes an internal event so `svc-contacts` indexes each registered Account's OPRF-evaluated token (computed with the server's secret OPRF key) without storing plaintext phone numbers.
- To discover contacts, a Device blinds each normalized E.164 phone number locally, sends blinded elements in rate-limited batches to `svc-contacts`, receives evaluated elements without the server learning the queried numbers, unblinds them locally, and matches the resulting tokens against prefix-bucketed lookup sets returned by `svc-contacts`.
- Strict per-Account batch and daily query quotas (Valkey sliding window) bound enumeration of the `+380` space even by authenticated clients.
- On web (where no native address book exists), the same OPRF flow supports single-number lookup.

## Consequences
- `svc-contacts` never observes plaintext phone numbers or unsalted client hashes during discovery queries; a DB dump of `svc-contacts` without the OPRF key cannot be dictionary-reversed.
- Adds an OPRF Rust crate (MIT/Apache-2.0, license-gated by `cargo deny`) to `wt-crypto-core` and exposes `blind` / `finalize` across uniffi and WASM.
- Rotating the server OPRF key requires re-indexing registered Accounts (re-evaluating from `svc-identity` or incremental epoch-tagged key rotation — deferred to M10 hardening).
- Authenticated enumeration is still bounded only by rate limits, not cryptographically prevented (inherent to any phone-number discovery without an out-of-band secret).

## Alternatives
- **Truncated SHA-256 batch lookup:** zero new crypto dependencies and one round-trip, but `+380` hashes are trivially reversible on server compromise. Rejected by the owner in favour of stronger server-side privacy.
- **SGX / AWS Nitro Enclave (Signal-style):** stronger server isolation, but unavailable on Oracle OKE free tier (`0006`) and operationally heavy for v1. Rejected.

Status: accepted (2026-11-22)
