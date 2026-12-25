# WiseTalk — Domain glossary

WiseTalk is an end-to-end encrypted messenger with voice/video calls (WhatsApp/Viber class).

## Terms

- **Account** — a person, identified by a verified phone number. Owns one Primary Device and zero or more Linked Devices.
  _Avoid_: user profile, login.
- **Device** — one installation of the app holding its own identity key pair. Each Device is its own MLS member; Accounts are never members directly.
- **Primary Device** — the phone that registered the Account. Approves Linked Devices and sends them history.
- **Linked Device** — a tablet or web client paired to an Account by scanning a QR code on the Primary Device.
- **Conversation** — a 1:1 or Group thread; cryptographically an MLS group whose members are Devices. _Avoid_: chat room, channel.
- **Group** — a Conversation with more than two Accounts, Admins, and a member list.
- **Admin** — a Group member authorized to add or remove members, promote or demote other Admins, edit Group Metadata, and create or revoke Group Invite Links. _Avoid_: owner, moderator, super-admin.
- **Group Metadata** — the Group's title, optional description, and optional avatar, encrypted end-to-end under a Group-scoped key so the server stores only opaque ciphertext.
- **Group Invite Link** — a revocable shareable link allowing a signed-in Account to join a Group without an Admin being online; carries an opaque server token plus the Group Metadata decryption key in the URL fragment (never sent to the server). _Avoid_: join code, public channel link.
- **External Commit** — an MLS (RFC 9420) Commit constructed by a joining Device from the Group's published `GroupInfo` to add itself to the Group without a prior `Welcome`.
- **GroupInfo** — the signed MLS snapshot of a Group's current epoch and ratchet tree published after each Commit so an authorized Invite Link holder can construct an External Commit.
- **Envelope** — one delivery of a Conversation ciphertext to one Device. A message is encrypted once per Conversation; the server copies it into one Envelope per member Device.
- **Mailbox** — the server-side per-Device queue of undelivered Envelopes. An Envelope is deleted once the Device acknowledges it.
  _Avoid_: message history, inbox (history lives only on Devices).
- **KeyPackage** — a one-time public key bundle a Device publishes so it can be added to a Conversation while offline. _Avoid_: prekey bundle.
- **Commit** — an MLS change to a Conversation's membership or keys; the server orders Commits per Conversation.
- **Receipt** — delivered / read signal, itself sent as an encrypted Envelope.
- **Typing indicator** — ephemeral signal showing a peer is currently composing in a Conversation; encrypted and never stored in a Mailbox.
- **Presence** — ephemeral online status and coarse last-seen timestamp for an Account, subject to the Account's privacy setting.
- **Call** — a real-time voice/video session for a Conversation, carried by a LiveKit room. 1:1 and Group.
- **Call Invite** — the signal that rings recipient Devices (VoIP push when the app is not running).
- **Media Blob** — an encrypted attachment stored in object storage; the decryption key travels inside the Envelope.
- **Contact Discovery** — finding which address-book phone numbers have Accounts, without uploading the address book in clear.
- **Registration Lock** — an optional PIN that must accompany the SMS code to register an Account's number on a new Primary Device. _Avoid_: 2FA, passcode.
- **One-time code** — the 6-digit code sent to a phone number to prove ownership; valid 5 minutes, single use. _Avoid_: OTP in user-facing text, SMS code (it may arrive over Telegram).
- **Code provider** — a channel that delivers one-time codes, tried in order: Telegram Gateway, TurboSMS, Twilio Verify. A dev provider only logs the code.
- **Session** — a Device-bound pair of a short access token (about 15 minutes) and a rotating refresh token. Revoking a Device ends its Session.
- **KeyPackage pool** — the one-time KeyPackages a Device keeps published (100, refilled below 25), plus one last-resort KeyPackage served only when the pool is empty.
- **Re-registration** — registering a number that already has an Account; the new phone becomes the Primary Device and every earlier Device is revoked.
- **Design Token** — a named design value (color, spacing, type, radius, motion) that components consume; never a raw literal.

## Open gaps

See `specs/foundation/spec.md` § Open questions.
