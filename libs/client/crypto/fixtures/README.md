# Publish envelope fixture

`envelope.v1.json` is the shared contract between the client (`signPublish`, slice S8a)
and the server-side envelope verifier (`svc-keys`, slice S7). A verifier passes when every
case gets its declared verdict.

## Wire shape (JSON, all bytes base64 standard with padding)

```json
{
  "format": "wisetalk.publish-envelope/v1",
  "ciphersuite": "MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519",
  "identityPublicKey": "<32-byte Ed25519 public key>",
  "cases": [
    { "name": "valid", "expect": "accept",
      "envelope": { "deviceId": "<string>", "packages": ["<KeyPackage>", "..."],
                    "lastResort": "<KeyPackage>", "signature": "<64 bytes>" } },
    { "name": "...", "expect": "reject", "envelope": { "...": "..." } }
  ]
}
```

- `identityPublicKey` is the key the Device registered. Verify each case's envelope with it.
- A `KeyPackage` is the TLS-serialized MLS KeyPackage (RFC 9420 section 10.1) as
  raw `KeyPackage` structure, not wrapped in an `MlsMessage`. The verifier does not parse it.
- `packages` are the one-time packages; `lastResort` is the single last-resort package.

## What is signed

```
message   = utf8(deviceId) || digest
digest    = SHA-256( frame(packages[0]) || ... || frame(packages[n-1]) || frame(lastResort) )
frame(b)  = u32_big_endian(len(b)) || b
signature = Ed25519(identity secret key, message)        (RFC 8032, pure Ed25519, 64 bytes)
```

Notes for the verifier:

- The digest covers `lastResort` too (as the final element), so it cannot be swapped. The
  spec text says `sha256(packages)`; this is the exact encoding of that sentence. Order
  matters: reordering `packages` must fail.
- The server verifies with any RFC 8032 Ed25519 implementation (strict verification, as
  `ed25519-dalek` `verify_strict`); it needs no MLS code. A signature that is not exactly 64
  bytes is a reject, not an error.
- `deviceId` is the server-assigned Device id string, hashed as its UTF-8 bytes.
- The fixture's rejection cases: `device-id-changed`, `package-byte-flipped`,
  `package-dropped`, `packages-reordered`, `last-resort-replaced`, `signature-flipped`,
  `signature-truncated`.

## Regenerating

`cargo run --example gen_envelope_fixture` in `libs/client/crypto/core` writes a new random
fixture (new key, new packages). Regenerate only if the format changes, and then bump
`format` to `v2` and add a new file; keep `v1` for verifiers still on it.

Tests that read it: `core/tests/fixture.rs` (Rust) and `src/crypto.web.spec.ts` (TS, uses
only `node:crypto`, no MLS code, as an independent check of the format).
