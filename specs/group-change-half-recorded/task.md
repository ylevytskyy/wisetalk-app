# Task: group-change-half-recorded

Status: done
Template: full
Lane: bug
Modules: none
Design: none
Ticket: none
Base: origin/main at b451428

## Goal
A group change that one service accepted and the other did not record is completed when the app repeats it.
> "Злито, далі"

(The answer to: go on with the server side of the same problem?)

`svc-messaging` accepts a change first, then `svc-groups` records it. When the second step failed, a repeat of the
same request was refused, so the two services disagreed for good and the device that made the change lost the group.

## Scope
- In: `apps/svc-messaging` (remembers accepted changes, one new table and one new internal call),
  `apps/svc-groups` (completes a repeated change; one new column), `messaging.proto`.
- Out: the app; direct chats; creating a group; an invite link that runs out while someone joins.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | A repeat completes a half-recorded change | Given a change `svc-messaging` accepted and `svc-groups` did not record, when the same request comes again, then it succeeds with the first result and the members, epoch and invite count are right | D1, D2 |
| R2 | A repeat never gives more rights | Given an accepted change, when a request with the same id asks for something else, then it is refused as before | D1 |
| R3 | A change is applied once | Given repeats at the same time, when they finish, then the change is recorded once | D1 |
| R4 | The rest works as before | Given the existing tests and CI, when they run, then they pass | D3, D4 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | A repeat of a fully recorded change gets its first epoch (flow) | `findIdempotentCommit` | `findRecorded`, matches the whole request | preserved | D1 |
| I2 | A change on an old epoch is refused with EPOCH_CONFLICT (error) | `submitCommit` in `svc-messaging` | same | preserved | D2 |
| I3 | Role, size, ownership and invite checks refuse as before (error) | `groups.service.ts` | same | preserved | D1 |
| I4 | A removed or leaving member is evicted from calls (flow) | `removeMember`, `leaveGroup` | same | preserved | D1 |
| I5 | An older epoch never overwrites a newer one (data) | `groups.service.ts` | same | preserved | D1 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | The group service tests, with a half-recorded change of every kind, pass | `cd apps/svc-groups && ../../node_modules/.bin/vitest run src/groups.service.spec.ts` | exit 0 | E3 |
| D2 | The messaging service and gRPC tests, with the remembered changes, pass | `cd apps/svc-messaging && ../../node_modules/.bin/vitest run src/messaging.service.spec.ts src/messaging.grpc.spec.ts` | exit 0 | E4 |
| D3 | All tests, lint, types and builds of the touched services and their callers pass | `pnpm nx run-many -t test lint typecheck build -p svc-groups svc-messaging svc-calls edge contracts-proto --skip-nx-cache` | exit 0 | E5 |
| D4 | All CI jobs on the pull request pass | `gh pr checks fix/group-change-half-recorded -R ylevytskyy/wisetalk-app` | exit 0 | E6 |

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
| E1 | `cd apps/svc-groups && ../../node_modules/.bin/vitest run src/groups.service.spec.ts` | EXEC | REFUTED, as expected: 11 of the new tests, refused with EPOCH_CONFLICT, NOT_A_MEMBER, INVALID_REQUEST or ADMIN_REQUIRED | `evidence/red-groups.log` | before the fix |
| E2 | `cd apps/svc-messaging && ../../node_modules/.bin/vitest run src/messaging.service.spec.ts src/messaging.grpc.spec.ts` | EXEC | REFUTED, as expected: 6 of the new tests | `evidence/red-messaging.log` | before the fix |
| E3 | `cd apps/svc-groups && ../../node_modules/.bin/vitest run src/groups.service.spec.ts` | EXEC | VERIFIED | `evidence/d1.log` | 478dc5a, 38 tests |
| E4 | `cd apps/svc-messaging && ../../node_modules/.bin/vitest run src/messaging.service.spec.ts src/messaging.grpc.spec.ts` | EXEC | VERIFIED | `evidence/d2.log` | 478dc5a, 20 tests |
| E5 | `pnpm nx run-many -t test lint typecheck build -p svc-groups svc-messaging svc-calls edge contracts-proto --skip-nx-cache` | EXEC | VERIFIED | `evidence/d3.log` | 478dc5a |
| E6 | `gh pr checks fix/group-change-half-recorded -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d4.log` | 478dc5a, 8 jobs |

Security: secrets PASS; dependencies SKIP, none changed; network SKIP, only the existing internal gRPC client gained a
call; permissions PASS, none changed; environments PASS, no new keys; access and data isolation PASS: the checks of
role, size, ownership and membership are skipped only for a request whose SHA-256, sender, group and id match a commit
`svc-messaging` accepted after those checks; changes recorded before the upgrade are still answered by group and id, as before, and nothing changes for them. The new internal call needs the same service token as the others.

## Criteria changes
- D1 and D2: the commands named `pnpm exec`, which does not run in a folder without a `package.json`. They now start the same test files with the same runner directly — user: "Приймаю" (2026-12-27)
- scope: one new column in `svc-groups`, added after the review: a change is recorded under its whole request, not only its id — user: "Приймаю" (2026-12-27)

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · first pass rejected: a change could go unrecorded when another member used its id first, and the concurrency test proved nothing; both fixed, second and third pass approved

## Handoff note
Not from a ticket.

## Known limits
- Only the device that made the change can complete it, by repeating the request.
- A change accepted before this version, or more than 30 days ago, cannot be completed this way.
- A different request that reuses an id is no longer answered or refused because of the id alone: it goes through all checks as a new one.
- `svc-messaging` must be deployed before `svc-groups`, and the old `svc-groups` stopped before migration 0002 runs. The old `svc-groups` cannot record group changes on the new schema, so a rollback must first remove rows that share an envelope id, then restore the old key. Accepted by the owner on 2026-12-27.
- The two services are tested apart, each against a stand-in for the other; the gRPC contract is tested on both sides.

## Open items and blockers
None.
