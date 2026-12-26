# Task: unknown-group-welcome

Status: done
Template: full
Lane: bug
Modules: mobile
Design: none
Ticket: none
Base: origin/main at c598b96

## Goal
When the app cannot find out whether an invitation (MLS Welcome) belongs to a group, it must not treat it as a direct chat, because then undelivered direct messages can be sent into the group.
> "Так, виправ"

(The answer to: start with private messages leaking into a group?)

## Scope
- In: how `libs/features/chat/src/engine.ts` handles a Welcome of unknown kind; `isGroupConversation` in `libs/features/groups/src/engine.ts`; the call in `apps/mobile/src/app/(app)/_layout.tsx` and its type in `apps/mobile/src/config/chat.ts`; tests, including a browser test in `apps/mobile/e2e/groups.spec.ts`.
- Out: the server; other causes of a stopped mailbox drain; repairing chats that were already merged.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | Private messages never go into the group | Given Bob has an undelivered direct message to Alice, when Alice adds Bob to a group and Bob's request about that group fails, then nothing from the direct chat is sent into the group and the direct chat stays as it was | D1, D3 |
| R2 | The invitation is not lost | Given that failure, when the server answers again, then the group appears by itself with the messages and membership changes that arrived meanwhile | D1, D3 |
| R3 | The app tells "unknown" from "not a group" | Given the request fails for any reason other than 404 GROUP_NOT_FOUND or 403 NOT_A_MEMBER, then the answer is "unknown" | D2 |
| R4 | Nothing else changes | Given the existing chat, group and app tests, when they run, then they pass | D1, D2, D3, D4, D5 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | A Welcome of a group is filed as a group, also while the server refuses with NOT_A_MEMBER (state) | `libs/features/chat/src/engine.ts:1379` | same function | preserved | D1, D2, E1, E2 |
| I2 | A Welcome of a direct chat (404) is filed as a direct chat, and two chats started at once merge into one with their messages re-sent (state) | `libs/features/chat/src/engine.ts:1444` | same function | preserved | D1, E1 |
| I3 | Messages that arrive before their Welcome are kept and shown after it (state) | `libs/features/chat/src/engine.ts:1516` | same function | preserved | D1, E1 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | With real MLS: no direct message enters the group, the direct chat is untouched, the invitation stays in the mailbox and is processed in order later, also without a manual drain; existing chat tests pass | `pnpm nx run features-chat:test --skip-nx-cache` | exit 0 | E1 |
| D2 | A failed request gives "unknown", 404 "not a group", 403 NOT_A_MEMBER "a group"; existing group engine tests pass | `pnpm nx run features-groups:test --skip-nx-cache` | exit 0 | E2 |
| D3 | In the browser, with the group request failing, the added person's direct chat stays alone; once requests work the group appears by itself and both sides can write; existing group scenarios pass | `pnpm nx run mobile:groups-e2e --skip-nx-cache` | exit 0 | E3 |
| D4 | App tests and lint pass | `pnpm nx run mobile:test --skip-nx-cache && pnpm nx run-many -t lint -p features-chat features-groups mobile --skip-nx-cache` | exit 0 | E4 |
| D5 | All CI jobs on the pull request pass | `gh pr checks fix/unknown-group-welcome -R ylevytskyy/wisetalk-app` | exit 0 | E5 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written, or "Not applicable" with a reason
- [x] Every done criterion has a command and a bar
- [x] Module items added below: test tiers are Node (chat engine with real MLS, groups engine with fake crypto), Jest (app) and Chromium (browser scenarios); iOS and Android were not run, the change is in code shared by all platforms
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Build
- [x] Red seen on the unfixed code for the right reason: private messages arrive in the group (`evidence/red-chat.log`), a failed request answers "not a group" (`evidence/red-groups.log`), the group never appears in the browser (`evidence/red-e2e.log`). Two gaps found in the fix itself were also seen red first: `evidence/red-interrupted.log`, `evidence/red-opened.log`
- [x] Green on the same commands

### Verify
- [x] Security report lines recorded: secrets PASS; dependencies SKIP (no manifest changed); network PASS (manual: only the existing groups API client is used); permissions PASS; environments PASS (the test stacks set a key the edge already reads); access PASS (no server guard touched)
- [x] Every criterion row points at an evidence row that ran its command
- [x] Refute pass walked this file row by row

### Close
- [x] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `pnpm nx run features-chat:test --skip-nx-cache` | EXEC | VERIFIED | `evidence/d1.log` | 79d12ee |
| E2 | `pnpm nx run features-groups:test --skip-nx-cache` | EXEC | VERIFIED | `evidence/d2.log` | 79d12ee |
| E3 | `pnpm nx run mobile:groups-e2e --skip-nx-cache` | EXEC | VERIFIED | `evidence/d3.log` | 79d12ee |
| E4 | `pnpm nx run mobile:test --skip-nx-cache && pnpm nx run-many -t lint -p features-chat features-groups mobile --skip-nx-cache` | EXEC | VERIFIED | `evidence/d4.log` | 79d12ee |
| E5 | `gh pr checks fix/unknown-group-welcome -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d5.log` | PR 3 at 79d12ee |
| E6 | `pnpm nx run mobile:chat-e2e --skip-nx-cache` | EXEC | VERIFIED | `evidence/e2e-chat.log` | red in CI before (`evidence/red-ci-chat-e2e.log`) |
| E7 | `pnpm nx run mobile:media-e2e --skip-nx-cache` | EXEC | VERIFIED | `evidence/e2e-media.log` | 303e116 before three comment lines were corrected; CI ran the committed files |
| E8 | `pnpm nx run mobile:calls-e2e --skip-nx-cache` | EXEC | VERIFIED | `evidence/e2e-calls.log` | 303e116 before three comment lines were corrected; CI ran the committed files |

## Criteria changes
- Task scope — the chat, media and calls browser tests now run the groups service, which the scope did not name. Accepted together with the dependency it shows: while the groups service is down, a new direct chat started by someone else waits unopened on the server. user: "Приймаю" (2026-12-26)
- Same cause, found after that acceptance and not covered by it; the owner is told before merging: on a newly linked device the existing direct chats also wait while the groups service is down. They open once it answers, within the 30 days the server keeps them.

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · earlier passes found one defect and two test gaps, all fixed; the last pass approved the code and walked this record

## Open items and blockers
None.
