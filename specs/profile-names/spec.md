# Profile names

Status: approved direction (owner, 2026-12-10). Branch `fix/peer-display-names` (stacked on `fix/chat-send-jumps-to-newest`).

## Problem
People appear as raw account UUIDs:
- In a DM, the person who receives a chat has no name for the other side. Only the person who starts the chat sets one, using the phone number they typed in Contacts (`ContactsScreen.tsx:74`, `engine.ts` welcome path).
- The same applies to group senders, group system events, group member lists and call screens. All of them fall back to the account ID.

The servers hold no names or phone numbers by design (ADR 0012). The client never stores its own phone number either (`auth-service.test.ts` "never writes the phone number to storage").

## Decision
Each person picks a **profile name** on their own device. It is shared only inside E2EE (MLS application) payloads, so servers never see it. The phone number is never stored or shared.

## Behaviour
1. **Own name.**
   - Settings has a "Your name" field.
   - The name is trimmed and must be 1–40 characters, with no control characters. Clearing the field removes the name.
   - It is stored locally in the app's secure storage. It is not synced between your own devices in v1; each device sets its own.
2. **Sharing.**
   - When a name is set, outgoing `text` and `media` payloads carry `senderName`.
   - A new payload `{ type: 'profile', senderAccountId, name }` is sent:
     - to every conversation when the name is saved or changed;
     - by the person who starts a DM, after creating it;
     - by a device that joins a DM or group through a welcome, after joining.
   - Older clients ignore it, because `decodeChatPayload` returns null for unknown types.
3. **Receiving.**
   - A received name is checked with the same rules as the own name, and anything invalid is dropped.
   - Names that claim to be from your own account are ignored.
   - Valid names are kept per account ID, persisted in the message store in a new profile-names table on native and web, and exposed in the engine snapshot as `profileNamesByAccount`.
   - The latest name received wins.
4. **Display.**
   - A person is shown by, in order: their profile name; the label you gave them (`peerDisplayName`, the number you typed); a localized fallback ("Unknown contact" / "Невідомий контакт").
   - A raw account ID is never shown.
   - Surfaces: the chat header, the conversation list, group message senders and system events, group info and new-group member lists, and the incoming and active call screens.

## Out of scope
- Syncing the name across your own devices.
- Avatars or photos.
- Showing the name on the killed-state lock-screen call; that stays the generic label (ADR 0012).
- Server changes.
- Asking for a name at sign-up.

## Acceptance (Given/When/Then)
- **Name in DM header.** Given Alice set the name "Alice", When Alice sends Bob a text, Then Bob's chat header and conversation list show "Alice".
- **Name before any message.** Given Alice set her name and starts a DM with Bob, When Bob receives the welcome and Alice's profile message, Then Bob's list shows "Alice" before any text.
- **Name change.** Given Alice changes her name to "Ali", When the change is saved, Then each of Alice's conversations receives a profile payload, and Bob's surfaces show "Ali".
- **No name.** Given Alice never set a name and Bob has no label for her, Then Bob sees "Unknown contact", not a UUID.
- **Label fallback.** Given Bob started the chat by typing Alice's number, and Alice has no name, Then Bob sees that number.
- **Invalid name.** Given a payload whose name is empty, longer than 40 characters, contains control characters or is not a string, Then it is ignored.
- **Persistence.** Given names were received, When the app restarts, Then the names are still shown.
- **Calls.** Given Alice has a name, When Alice calls Bob, Then Bob's incoming and active call screens show "Alice".
- **Groups.** Given group members have names, Then the sender label above their messages and system events such as "X added Y" use those names.
