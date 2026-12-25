# 0003 — Store-and-forward message history

## Context
Messages are E2EE (0001) and Accounts can have Linked Devices.

## Decision
The server keeps only a per-Device Mailbox of undelivered Envelopes and deletes each Envelope once the Device acknowledges it. History lives on Devices in an encrypted local store. A new Linked Device receives history over an encrypted transfer from the Primary Device. Media Blobs in object storage expire on a TTL.

## Consequences
- Small server store with low breach impact; no server-side search or history.
- Losing every Device loses history until encrypted backups exist (post-v1).
- The Primary Device must be online to seed a Linked Device.

## Alternatives
Server-side encrypted history (Telegram-style cloud sync): rejected; needs a wide-column store and per-message key distribution to every Device.

Status: accepted (2026-10-02)
