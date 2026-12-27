# Task: invite-join-race

Status: open
Template: full
Lane: bug
Modules: none
Design: none
Ticket: none
Base: origin/main at 456f07e

## Goal
Someone who joins by an invite link is recorded in the group even if the link is revoked, expires or runs out meanwhile.
> "Злито, далі"

(The answer to: fix joining a group by a link in `wisetalk-app`, with a failing test, the fix and a separate PR?)

`svc-messaging` accepted the join first, and only then `svc-groups` checked the link again. When the link had
stopped working in between, the person got the messages of the group but was not listed as a member.

## Scope
- In: `apps/svc-groups`: joining by a link; one new table.
- Out: the app; `svc-messaging`; every other group change.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | An accepted join is always recorded | Given a join `svc-messaging` accepted, when the link is revoked, expires or runs out before the join is recorded, then the person is a member in both services | D1 |
| R2 | A link that stopped working lets nobody in | Given a link that is revoked, expired or fully used, when someone starts to join, then they are refused before `svc-messaging` is asked | D1 |
| R3 | The limit of uses holds | Given a link with one use left, when a second person joins while the first is joining, then the second is refused; a join that did not happen gives its use back | D1 |
| R4 | The rest works as before | Given the existing tests and CI, when they run, then they pass | D2, D3 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | Revoked, expired and used-up links are refused with their own codes (error) | `joinByInviteLink` | same | preserved | D1 |
| I2 | A repeat of a join counts one use (data) | `joinByInviteLink` | same | preserved | D1 |
| I3 | A join that meets a link revoked meanwhile is refused after it was accepted (flow) | `joinByInviteLink` | none: this is the bug, an accepted join now stands | removed | D1 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | The group service tests, with links that stop working during a join, pass | `cd apps/svc-groups && ../../node_modules/.bin/vitest run src/groups.service.spec.ts` | exit 0 | E2 |
| D2 | All tests, lint, types and builds of the service and its caller pass | `pnpm nx run-many -t test lint typecheck build -p svc-groups edge --skip-nx-cache` | exit 0 | E3 |
| D3 | All CI jobs on the pull request pass | `gh pr checks fix/invite-join-race -R ylevytskyy/wisetalk-app` | exit 0 | O1 |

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
- [ ] Every criterion row points at an evidence row that ran its command
- [ ] Refute pass walked this file row by row

### Close
- [ ] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `cd apps/svc-groups && ../../node_modules/.bin/vitest run src/groups.service.spec.ts` | EXEC | REFUTED, as expected: 6 of the new tests | `evidence/red.log` | before the fix |
| E2 | `cd apps/svc-groups && ../../node_modules/.bin/vitest run src/groups.service.spec.ts` | EXEC | VERIFIED | `evidence/d1.log` | 54 tests |
| E3 | `pnpm nx run-many -t test lint typecheck build -p svc-groups edge --skip-nx-cache` | EXEC | VERIFIED | `evidence/d2.log` | current |

Security: secrets PASS; dependencies SKIP, none changed; network SKIP, no call added; permissions PASS, none changed;
environments PASS, no new keys; access and data isolation PASS: whoever holds a link can still join only while it is
active and has uses left, checked under a lock before `svc-messaging` is asked. A repeat is let past the check only when
`svc-messaging` confirms it accepted exactly this request.

## Criteria changes
None.

## Refute pass
Refute pass: pending

## Handoff note
Not from a ticket.

## Known limits
- A join that got no answer holds its use of the link for a minute after its last try, then the next person to join can take it. If that join was in fact accepted and is repeated later still, it is recorded over the limit.
- A join is completed only when the joining device repeats it, and not in a group that was closed meanwhile.
- Before the link is checked, `svc-messaging` is asked only whether it accepted this very request earlier; that changes nothing there.
- While old and new versions of `svc-groups` run together, the old one still has the bug.
- The two services are tested apart, `svc-messaging` by a stand-in.

## Open items and blockers
- [ ] O1 CI on the pull request — needs: a finished run, from GitHub
- [ ] O2 I3, a join accepted before the link was revoked now stands — needs: acceptance, from the owner
