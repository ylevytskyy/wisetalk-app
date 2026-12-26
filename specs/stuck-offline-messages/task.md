# Task: stuck-offline-messages

Status: done
Template: full
Lane: bug
Modules: mobile
Design: none
Ticket: none
Base: origin/main at fa6c02b

## Goal
One offline message whose processing fails must not hold back the messages after it, and must itself be finished later without being lost.
> "Так, виправ"

(The answer to: start with the stuck offline messages?)

## Scope
- In: how `libs/features/chat/src/engine.ts` reads and acknowledges the mailbox, retries, and handles messages kept until their Welcome; its tests in `engine.spec.ts`.
- Out: the server; the message stores; removing messages that can never be decrypted from the server before they expire; other audit findings.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | Later messages are not held back | Given several offline messages, when finishing one of them fails (its delivery receipt cannot be sent, a group update fails, or it cannot be decrypted), then all the others are shown and acknowledged | D1 |
| R2 | The failed one is finished later by itself | Given that failure was temporary, when the network is back, then the step is repeated without opening the message twice, the sender sees "delivered" and the mailbox is empty, also after an app restart | D1, D2 |
| R3 | Nothing is lost | Given a message that cannot be decrypted now, then it stays on the server; given the app dies between decrypting and saving, then the message can still be decrypted | D1 |
| R4 | Nothing else changes | Given the existing chat, group and app tests, when they run, then they pass | D1, D2, D3, D4 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | A Welcome of unknown kind and everything after it in that conversation wait on the server and are asked about again (state) | `libs/features/chat/src/engine.ts:1361` | same function | preserved | D1, E1 |
| I2 | Messages before their Welcome are kept and shown after it (state) | `libs/features/chat/src/engine.ts:1593` | same function | preserved | D1, E1 |
| I3 | Two chats started at once merge into one with their messages re-sent (state) | `libs/features/chat/src/engine.ts:1606` | `finishResends` and `resendMessageIntoGroup` in the same file | preserved | D1, E1 |
| I4 | Handled envelopes are acknowledged; delivered receipts go only to other people's messages (side effect) | `libs/features/chat/src/engine.ts:1317` | same file | preserved | D1, D2, E1, E2 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | With real MLS: one failing envelope of each kind does not hold back the rest, is finished later, survives a restart; existing chat tests pass | `pnpm nx run features-chat:test --skip-nx-cache` | exit 0 | E1 |
| D2 | In the browser: with sending refused for the first receipt after reopening, both offline messages appear, and the mailbox empties by itself; the existing chat scenario passes | `pnpm nx run mobile:chat-e2e --skip-nx-cache` | exit 0 | E2 |
| D3 | App tests and lint pass | `pnpm nx run mobile:test --skip-nx-cache && pnpm nx run-many -t lint -p features-chat mobile --skip-nx-cache` | exit 0 | E3 |
| D4 | All CI jobs on the pull request pass | `gh pr checks fix/stuck-offline-messages -R ylevytskyy/wisetalk-app` | exit 0 | E4 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written, or "Not applicable" with a reason
- [x] Every done criterion has a command and a bar
- [x] Module items added below: test tiers are Node (chat engine with real MLS), Jest (app) and Chromium (browser scenario); iOS and Android are not run, the change is in code shared by all platforms
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Build
- [x] Red seen on the unfixed code for the right reason: the first failure stops the reading and the next attempt cannot decrypt (`evidence/red-chat.log`; one more test there failed because two messages shared a millisecond, fixed with a test clock), and the second offline message never appears in the browser (`evidence/red-e2e.log`). Tests added after the review were checked by removing each fix and seeing them fail
- [x] Green on the same commands

### Verify
- [x] Security report lines recorded: secrets PASS; dependencies SKIP (no manifest changed); network PASS (manual: only the existing messaging API client is used); permissions PASS; environments PASS (no key added); access PASS (no server guard touched)
- [x] Every criterion row points at an evidence row that ran its command
- [x] Refute pass walked this file row by row

### Close
- [x] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `pnpm nx run features-chat:test --skip-nx-cache` | EXEC | VERIFIED | `evidence/d1.log` | 9d63764 |
| E2 | `pnpm nx run mobile:chat-e2e --skip-nx-cache` | EXEC | VERIFIED | `evidence/d2.log` | 9d63764 |
| E3 | `pnpm nx run mobile:test --skip-nx-cache && pnpm nx run-many -t lint -p features-chat mobile --skip-nx-cache` | EXEC | VERIFIED | `evidence/d3.log` | 9d63764 |
| E4 | `gh pr checks fix/stuck-offline-messages -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d4.log` | the pull request at 9d63764 |
| E5 | `pnpm nx run mobile:groups-e2e --skip-nx-cache` | EXEC | VERIFIED | `evidence/e2e-groups.log` | b722f63; CI ran 9d63764 |

## Known limits
- If saving a message to the local disk fails, another one is then saved and the app restarts, the first can be lost. Already so on the base.
- A message still being sent when a restart interrupts the merge of two chats is not sent again. Already so on the base.
- If the app is killed while messages kept until a group's Welcome are being finished, those shown after the restart can lack a sender name. On the base they are lost.
- An envelope that was opened but not confirmed before a restart, and that brought no message (a receipt, a name, a group change), stays on the server until it expires. It blocks nothing. A group change is already applied then, but the refresh after it is not repeated.
- When two people start a chat at once, messages of the group that lost, received before its Welcome, are not looked at again after a restart. If their receipt had failed, the sender keeps seeing "sent".

## Criteria changes
- R2, D1 — "also after a restart" holds for messages, except as listed under Known limits; for a group change, a receipt or a name only without a restart in between. user: "Приймаю" (2026-12-26)

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · two passes rejected the change (a second chat after a half-finished Welcome, messages lost when the app dies during a hanging request, missing tests); these are fixed, the rest is listed under Known limits; the last code pass approved

## Open items and blockers
None.
