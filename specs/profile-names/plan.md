# Profile names — plan

Spec: `specs/profile-names/spec.md`. Test-first, one behaviour at a time. Run Node 24 for tooling: `export PATH=$HOME/.nvm/versions/node/v24.22.2/bin:$PATH`.

## Slices
1. **Payload codec** (`libs/features/chat/src/receipts.ts`).
   - Add a `ProfilePayload` and optional `senderName` on `TextPayload`/`MediaPayload`, plus a shared `normalizeProfileName(raw): string | null` (trim; 1–40 characters, counted with `[...s].length`; no control characters).
   - Decode validates; an invalid `senderName` is dropped and the rest of the payload kept.
   - Tests in the existing receipts/codec spec.
2. **Store** (`libs/client/store`).
   - Add `saveProfileName(accountId, name, updatedAt)` and `listProfileNames()` to `MessageStore`.
   - Native: SQLite table and `user_version` bump with a migration test. Web: IndexedDB object store and version bump.
   - `clearAll` wipes it. Specs for both stores.
3. **Engine, receive side** (`libs/features/chat/src/engine.ts`).
   - Handle the `profile` payload and `senderName` on text/media. Ignore your own account; persist; add `profileNamesByAccount` to the snapshot.
   - Load the stored names on start. Update the fake engine (`test-support/fake-chat-engine.ts`).
4. **Engine, send side.**
   - `setProfileName(name | null)` stores locally through an injected port (mobile wires it to the secure store).
   - When set, attach `senderName` to outgoing text and media, and send a `profile` payload to every conversation on change, after creating a DM, and after joining through a welcome.
5. **Name resolution.**
   - One resolver, `resolvePersonName(accountId, snapshot, labels)`, in features-chat: profile name, then the DM `peerDisplayName`, then undefined.
   - Callers render the localized fallback ("Unknown contact"; uk "Невідомий контакт").
   - Use it in `ChatScreen` (header, `resolveSenderName`), `ConversationListScreen`, `apps/mobile/src/app/(app)/groups/[id]/info.tsx`, `groups/new.tsx`, `apps/mobile/src/config/call-names.ts` and the call-name lookup in `apps/mobile/src/app/(app)/_layout.tsx`.
   - Remove raw-ID fallbacks.
6. **Settings UI.** Add a "Your name" field on `apps/mobile/src/app/(app)/settings.tsx` (en and uk strings), with a save action that calls `engine.setProfileName`.
7. **Device check (orchestrator).** On the iOS simulator (Bob) plus the web user (Alice): set Alice's name, then check that Bob's list, header and call screen show it.

## Gates
- `nx run-many -t lint test -p features-chat client-store mobile` (plus any other touched project) passes.
- The mobile `tsc` error count stays at 32 or lower.
- Independent review, then the device check.
