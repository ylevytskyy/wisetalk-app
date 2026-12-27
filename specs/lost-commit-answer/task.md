# Task: lost-commit-answer

Status: done
Template: full
Lane: bug
Modules: none
Design: none
Ticket: none
Base: origin/main at 459abe8

## Goal
A group change whose answer is lost no longer locks this device out of the group.
> "Злито, далі"

(The answer to: go on with the remaining high findings of the audit?)

When the server accepted a change of the group but its answer did not arrive, the app dropped its own copy of the
change. The server never sends a device its own change, so the device stayed on the old group key for good.

## Scope
- In: `libs/features/groups/src/engine.ts` and its tests; stopping the engine in `apps/mobile/src/app/(app)/_layout.tsx`.
- Out: the server; direct chats; creating a group; request timeouts.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | A lost answer does not lock the device out | Given a change the server accepted, when the answer is lost, then the app sends the same change again until the server answers, and applies it | D1 |
| R2 | A change that was refused is still dropped | Given a clear refusal, or a server that fails and did not take the change, when the app learns it, then it drops its copy and reports the error | D1 |
| R3 | Changes of one group do not disturb each other | Given a change waiting for its answer, when another change of the same group starts, then it waits for the first | D1 |
| R4 | Nothing runs on after sign-out | Given a waiting change, when the app stops the engine, then the waiting ends and the change is not dropped | D1 |
| R5 | The rest works as before | Given the existing tests and CI, when they run, then they pass | D2, D3, D4 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | On an epoch conflict: drop, read the mailbox, build the change again, at most 3 times (flow) | `withEpochConflictRetry` | same | preserved | D1 |
| I2 | A first clear refusal is reported at once (error) | `withEpochConflictRetry` | `submitCommit` | preserved | D1 |
| I3 | Joining by link asks for the group again on a conflict (flow) | `joinByInviteLink` | same | preserved | D1 |
| I4 | Adding or removing an own device skips a group that refuses it (error) | `addOwnDeviceToAllGroups`, `removeOwnDeviceFromAllGroups` | same | preserved | D1 |
| I5 | Without a network, a change that loads data first fails at once (error) | all operations | same | preserved | D1 |
| I6 | The server answers a repeated change with its first result (flow) | `apps/svc-groups/src/groups.service.ts` | same, not changed | preserved | D3 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | The group engine tests, with lost answers for every kind of change, pass | `cd libs/features/groups && pnpm exec vitest run src/engine.spec.ts` | exit 0 | E2 |
| D2 | All group and app tests, lint and builds pass | `pnpm nx run-many -t test lint build -p features-groups mobile --skip-nx-cache` | exit 0 | E3 |
| D3 | The server tests, with the repeated change, pass | `pnpm nx run svc-groups:test --skip-nx-cache` | exit 0 | E4 |
| D4 | All CI jobs on the pull request pass | `gh pr checks fix/lost-commit-answer -R ylevytskyy/wisetalk-app` | exit 0 | E6 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written
- [x] Every done criterion has a command and a bar
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Build
- [x] Red seen for the right reason
- [x] Green on the same command

### Verify
- [x] Security report lines recorded
- [x] Every criterion row points at an evidence row that ran its command
- [x] Refute pass walked this file row by row

### Close
- [x] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `cd libs/features/groups && pnpm exec vitest run src/engine.spec.ts` | EXEC | RED | `evidence/red.log` | old engine with the new tests: 11 of 34 fail, the change is sent once and dropped |
| E2 | `cd libs/features/groups && pnpm exec vitest run src/engine.spec.ts` | EXEC | VERIFIED | `evidence/d1.log` | 41 tests passed |
| E3 | `pnpm nx run-many -t test lint build -p features-groups mobile --skip-nx-cache` | EXEC | VERIFIED | `evidence/d2.log` | tests, lint and builds of both projects |
| E4 | `pnpm nx run svc-groups:test --skip-nx-cache` | EXEC | VERIFIED | `evidence/d3.log` | 17 tests passed; the server is not changed |
| E5 | `security-check.sh --base origin/main` | EXEC | PASS | none | secrets PASS, permissions PASS, dependencies and network SKIP (nothing changed there); by hand: environments and secrets PASS, access and data isolation SKIP (none touched) |
| E6 | `gh pr checks fix/lost-commit-answer -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d4.log` | all 8 jobs passed on `025c215`; only this file changed after it |

## Criteria changes
None.

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · two passes found that a group without an answer held up unlinking a device, and that a new device could miss a group; both fixed, then approved

## Handoff note
Not from a ticket.

## Known limits
- The waiting lives in memory: if the app is closed before the server answers, the old problem remains for that change, and a change that was still in the queue is not sent.
- Tested with a fake server and fake encryption only, not on a device.
- The line in `_layout.tsx` that stops the engine has no automated test.
- While the connection is down, a member change that was already sent, or that waits behind one, keeps its screen busy until the server answers (narrows I5). Changes of an own device go on in the background.
- Joining by link does not wait for another join of the same group (narrows R3).
- A repeated leave is confirmed, but without the name of the new admin (narrows I6).

## Open items and blockers
None.
