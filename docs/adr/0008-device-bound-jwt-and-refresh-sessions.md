# 0008 — Device-bound short JWT and rotating refresh token

## Context

Every service and the realtime gateway need to know who a request comes from. The session model touches all of them and is hard to change once clients ship.

## Decision

After a verified one-time code, `svc-identity` issues a Device-bound pair. The access token is a JWT signed with EdDSA, valid about 15 minutes, checked locally by `edge` with no call to `svc-identity`. The refresh token is opaque, stored only as a hash in the `svc-identity` schema, bound to one Device, and rotated on every use. Presenting a just-rotated token again within a short server grace window (10 seconds) issues a fresh Session without revoking the chain, so a lost response, killed app before saving, or concurrent web tabs do not force a sign-out; reuse after the grace window is treated as theft and revokes the Device's entire token chain. Revoking a Device closes its refresh token immediately (no grace window); its access token expires on its own. Services call each other with short internal JWTs (EdDSA, `aud` = target service) verified by a `server-grpc` interceptor; mTLS can replace the transport later without touching business code.

## Consequences

- A revoked Device can keep calling `edge` for up to about 15 minutes. `realtime` closes its socket at once on the revocation event, so this gap only affects plain REST.
- The signing key must be rotatable: tokens carry a `kid`.
- Web holds the refresh token in an `HttpOnly` cookie set by `edge`; native clients hold it in the platform secure store.

## Alternatives

- Opaque session tokens in Valkey: instant revocation, but every call needs a network hop and `realtime` depends on Redis.
- Per-request signature with the Device key: strongest binding, but the web has no reliable key store for it and every call would need the crypto module.

Status: accepted (2026-10-06)
