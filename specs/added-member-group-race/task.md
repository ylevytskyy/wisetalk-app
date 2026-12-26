# Task: added-member-group-race

Status: done
Template: full
Lane: bug
Modules: mobile
Design: none
Ticket: none
Base: origin/main at 825d992

## Goal
Find out whether a person added to an existing group can see it as a direct chat because their request overtakes the server's record, and fix it if so.
> "Так, після злиття"

(The answer to: test the similar risk first, and fix it only if the bug is real.)

## Scope
- In: `refreshGroup` and a new `isGroupConversation` in `libs/features/groups/src/engine.ts` with tests; the call in `apps/mobile/src/app/(app)/_layout.tsx`; a browser test in `apps/mobile/e2e/groups.spec.ts`.
- Out: the server, its access rules and the order in which it records members; how a Welcome is filed when the network fails.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | Prove or refute the risk with a test, then fix it if real | Given Alice has a direct chat with Charlie and a group with Bob, when she adds Charlie and the server records the new member later than it delivers the invitation, then Charlie sees the group with its name, apart from the direct chat, and can read and write in it | D1, D2 |
| R2 | Nothing else changes | Given the existing group, chat and app tests, when they run, then they pass | D1, D2, D3, D4 |

## Root cause
`svc-groups` delivers the Welcome first and records the new member afterwards. The added person's client asks for the group as soon as the Welcome arrives, gets 403 NOT_A_MEMBER, takes that for "not a group" and merges the group into its direct chat with the person who added them; that chat then turns into an untitled group with 0 members. Seen three times in the browser on the unfixed code: twice with the member record delayed by 0.6 s (only the first run was saved, `evidence/red-e2e.log`) and once with no delay at all, where the trace, not saved here, showed the 403 while the server was still answering the add request. The checks that the direct chat stays separate and that the added person reads a new message were added after the fix.

The client now reads NOT_A_MEMBER as "the group exists, the record is late" (a direct chat gets 404 GROUP_NOT_FOUND). It asks again for up to 1.5 s and files the Welcome as a group either way.

Known limits, from the review: a group whose members never loaded is no longer marked removed on a 403 alone; the removal Commit still marks it, except when the person left from another own device. While the server keeps refusing, each refresh holds the message queue for up to 1.5 s.

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | `refreshGroup` marks a known group removed on 403 NOT_A_MEMBER (state) | `libs/features/groups/src/engine.ts:875` | same function, after the retries | preserved | D2, E2 |
| I2 | `refreshGroup` asks again while the server is behind a processed Commit (state) | `libs/features/groups/src/engine.ts:866` | same function | preserved | D2, E2 |
| I3 | A Welcome of a direct chat is filed as a direct chat: the group endpoint answers 404 (state) | `apps/mobile/src/app/(app)/_layout.tsx:158` | `GroupsEngine.isGroupConversation` | preserved | D1, D2, E1, E2 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | In the browser, with the member record delayed in the database, the added person sees the group with its name and exchanges messages in it; the existing group scenario passes | `pnpm nx run mobile:groups-e2e --skip-nx-cache` | exit 0 | E1 |
| D2 | The engine asks again on NOT_A_MEMBER, treats a group that still refuses as a group, a 404 as not a group; existing group engine tests pass | `pnpm nx run features-groups:test --skip-nx-cache` | exit 0 | E2 |
| D3 | Chat and app tests and lint pass | `pnpm nx run features-chat:test --skip-nx-cache && pnpm nx run mobile:test --skip-nx-cache && pnpm nx run-many -t lint -p features-groups mobile --skip-nx-cache` | exit 0 | E3 |
| D4 | All CI jobs on the pull request pass | `gh pr checks fix/added-member-group-race -R ylevytskyy/wisetalk-app` | exit 0 | E4 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written, or "Not applicable" with a reason
- [x] Every done criterion has a command and a bar
- [x] Module items added below: none beyond the build items
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Build
- [x] Red seen twice on the unfixed code for the right reason: the group is missing from the list (`evidence/red-e2e.log`), NOT_A_MEMBER is thrown at once (`evidence/red-unit.log`)
- [x] Green on the same commands

### Verify
- [x] Security report lines recorded: secrets PASS; dependencies SKIP (no manifest changed); network PASS (manual: only the existing groups API client is used); permissions PASS; environments PASS (no key added); access PASS (no server guard touched, the server still refuses non-members)
- [x] Every criterion row points at an evidence row that ran its command
- [x] Refute pass walked this file row by row

### Close
- [x] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `pnpm nx run mobile:groups-e2e --skip-nx-cache` | EXEC | VERIFIED | `evidence/d1.log` | 84832c2 |
| E2 | `pnpm nx run features-groups:test --skip-nx-cache` | EXEC | VERIFIED | `evidence/d2.log` | 84832c2 |
| E3 | `pnpm nx run features-chat:test --skip-nx-cache && pnpm nx run mobile:test --skip-nx-cache && pnpm nx run-many -t lint -p features-groups mobile --skip-nx-cache` | EXEC | VERIFIED | `evidence/d3.log` | 84832c2 |
| E4 | `gh pr checks fix/added-member-group-race -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d4.log` | PR 2 at 84832c2 |

## Criteria changes
None.

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · approved the code with no blocking finding; the second pass walked this record

## Open items and blockers
None.
