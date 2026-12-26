# Task: realtime-valkey-outage

Status: done
Template: full
Lane: bug
Modules: backend
Design: none
Ticket: none
Base: origin/main at 30d250e

## Goal
A Valkey failure must close at most the WebSocket connection it touched, never stop the realtime server.
> "Так, виправ"

(The answer to: start with the Valkey failure that stops the WebSocket server?)

## Scope
- In: how `apps/realtime` handles failed Valkey commands on a WebSocket connection and in the shared channel subscriptions; the option for it in the shared Valkey client; its tests.
- Out: other services; the apps.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | The server survives | Given connected users and Valkey away, when someone connects, signs in, renews a token or subscribes to presence, then the server process keeps running and other connections stay open | D1, D2 |
| R2 | The affected user reconnects by themself | Given a command failed for a connection, then only that connection is closed with a code after which the app reconnects with a growing delay | D1 |
| R3 | Delivery works again | Given Valkey is back, then connections that stayed open and new ones both receive messages | D1, D2 |
| R4 | Nothing else changes | Given the existing realtime tests and all CI jobs, when they run, then they pass | D1, D3, D4 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | A revoked device cannot connect or renew its token; if the check itself fails, it is not let in (state) | `apps/realtime/src/ws/gateway.ts:242` | same file | preserved | D1, E1 |
| I2 | Failed typing and acknowledgement calls do not close the connection (error) | `apps/realtime/src/ws/gateway.ts:432` | same file | preserved | D1, E1 |
| I3 | Several connections of one device share one channel subscription (state) | `apps/realtime/src/delivery/subscriber.ts:52` | same function | preserved | D1, E1 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | With a real Valkey cut off and restored: each kind of request closes only its own connection, nothing is left unhandled, delivery resumes; existing realtime tests pass | `pnpm nx run realtime:test --skip-nx-cache` | exit 0 | E1 |
| D2 | The built service itself stays alive through an outage and delivers afterwards | `pnpm nx run realtime:build --skip-nx-cache && node specs/realtime-valkey-outage/evidence/service-outage.mjs` | exit 0 | E2 |
| D3 | Lint and types pass | `pnpm nx run-many -t lint typecheck -p realtime --skip-nx-cache` | exit 0 | E3 |
| D4 | All CI jobs on the pull request pass | `gh pr checks fix/realtime-valkey-outage -R ylevytskyy/wisetalk-app` | exit 0 | E4 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written, or "Not applicable" with a reason
- [x] Every done criterion has a command and a bar
- [x] Module items added below: the service runs against a real Valkey container behind a proxy that can be cut; no deployed environment is touched
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Build
- [x] Red seen on the unfixed code for the right reason: connections whose request failed stay open without an answer or end with the wrong code (`evidence/red-tests.log`), and the built service exits with code 1 when Valkey goes away (`evidence/red-service.log`). The second drop while restoring subscriptions, found by the reviewer, was also seen failing first (`evidence/red2-tests.log`, `evidence/red2-service.log`)
- [x] Green on the same commands

### Verify
- [x] Security report lines recorded: secrets PASS; dependencies SKIP (no manifest changed); network PASS (manual: no new outgoing calls); permissions PASS; environments PASS (no key added); access PASS (a revocation check that fails keeps the device out; the reviewer made it fail open and a test went red)
- [x] Every criterion row points at an evidence row that ran its command
- [x] Refute pass walked this file row by row

### Close
- [x] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `pnpm nx run realtime:test --skip-nx-cache` | EXEC | VERIFIED | `evidence/d1.log` | 5d20b00 |
| E2 | `pnpm nx run realtime:build --skip-nx-cache && node specs/realtime-valkey-outage/evidence/service-outage.mjs` | EXEC | VERIFIED | `evidence/d2.log` | 5d20b00 |
| E3 | `pnpm nx run-many -t lint typecheck -p realtime --skip-nx-cache` | EXEC | VERIFIED | `evidence/d3.log` | 5d20b00 |
| E4 | `gh pr checks fix/realtime-valkey-outage -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d4.log` | the pull request at 5d20b00 |

## Known limits
- Outages were played with a proxy in front of a real Valkey; a real failover and tens of thousands of connections were not tried.

## Criteria changes
- Task scope: the shared Valkey client got one new option, needed for restoring subscriptions; the "out" list was shortened. user: "Приймаю" (2026-12-26)

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · the first pass rejected the change (a second drop while restoring subscriptions still stopped the service; a long outage ended sign-in with the wrong close code); both fixed, the second pass approved the code; the third rejected this record over an unlisted scope change and a missing test for failed acknowledgements; both fixed, the last pass approved code and record

## Open items and blockers
None.
