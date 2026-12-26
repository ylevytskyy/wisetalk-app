# Task: realtime-upgrade-and-shutdown

Status: done
Template: full
Lane: bug
Modules: backend
Design: none
Ticket: none
Base: fix/realtime-valkey-outage at b31a4c8 (pull request 5, not merged yet)

## Goal
No single request may stop the realtime service, and the service must finish when it is told to stop, also with users connected.
> "Злито, виправ"

(The answer to: pull request 5 merged — fix the stop caused by one request? The message before it proposed to add the hanging shutdown to the same change.)

## Scope
- In: how `apps/realtime/src/ws/gateway.ts` reads the address of an upgrade request and how it closes connections on shutdown; its tests.
- Out: other services; the apps; deployment settings.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | No request stops the service | Given a running service with a connected user, when an upgrade request with an unreadable address arrives, then it is refused with 400, the service keeps running and the user stays connected | D1, D2 |
| R2 | The service finishes when told to | Given connected users, also one that does not answer, when the service gets SIGTERM, then users that answer are closed with 1001 and the process ends within 10 seconds, with Valkey up or away | D1, D2 |
| R3 | Nothing else changes | Given the existing realtime tests and all CI jobs, when they run, then they pass | D1, D3, D4 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | Upgrade requests: 404 for another path, 403 for a refused origin, 429 over the connection caps, otherwise accepted (error) | `attach` in `apps/realtime/src/ws/gateway.ts` | same function | preserved | D1, E1 |
| I2 | On shutdown the heartbeat stops, no new connection is accepted, and connections leave their channels and presence before Valkey is closed (state) | `onApplicationShutdown` in `apps/realtime/src/ws/gateway.ts` | same file | preserved | D1, E1 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | Unreadable addresses get 400 and change nothing for others; each refusal of I1 works; shutdown ends with an answering and a silent client and marks the user offline; existing tests pass | `pnpm nx run realtime:test --skip-nx-cache` | exit 0 | E1 |
| D2 | The built service itself: survives the request; ends on SIGTERM within 10 s with connected clients, with Valkey up and away | `pnpm nx run realtime:build --skip-nx-cache && node specs/realtime-upgrade-and-shutdown/evidence/service.mjs` | exit 0 | E2 |
| D3 | Lint and types pass | `pnpm nx run-many -t lint typecheck -p realtime --skip-nx-cache` | exit 0 | E3 |
| D4 | All CI jobs on the pull request pass | `gh pr checks fix/realtime-upgrade-and-shutdown -R ylevytskyy/wisetalk-app` | exit 0 | E4 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written, or "Not applicable" with a reason
- [x] Every done criterion has a command and a bar
- [x] Module items added below: real requests go to the built service on this machine; no deployed environment is touched
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Build
- [x] Red seen on the unfixed code for the right reason: `Invalid URL` thrown in the upgrade handler and a shutdown that never ends (`evidence/red-tests.log`), on the built service too (`evidence/red-service.log`). The cases the reviewer found were also seen failing first: a half-sent request and a client that left just before (`evidence/red2-tests.log`), a Valkey that is away longer or never answers (`evidence/red3-tests.log`, `evidence/red3-service.log`)
- [x] Green on the same commands

### Verify
- [x] Security report lines recorded: secrets PASS; dependencies SKIP (no manifest changed); network PASS (manual: no new outgoing calls); permissions PASS; environments PASS (no key added); access PASS (manual: the origin check and connection caps are unchanged, the address check only refuses more)
- [x] Every criterion row points at an evidence row that ran its command
- [x] Refute pass walked this file row by row

### Close
- [x] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `pnpm nx run realtime:test --skip-nx-cache` | EXEC | VERIFIED | `evidence/d1.log` | 9d71585 |
| E2 | `pnpm nx run realtime:build --skip-nx-cache && node specs/realtime-upgrade-and-shutdown/evidence/service.mjs` | EXEC | VERIFIED | `evidence/d2.log` | 9d71585 |
| E3 | `pnpm nx run-many -t lint typecheck -p realtime --skip-nx-cache` | EXEC | VERIFIED | `evidence/d3.log` | 9d71585 |
| E4 | `gh pr checks fix/realtime-upgrade-and-shutdown -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d4.log` | the pull request at 9d71585 |

## Known limits
- While Valkey is away the service cannot mark its users offline before it ends; they can look online until the entry expires, a day after their last sign-in.
- With Kafka stalled, Valkey not answering and a half-sent request arriving late in the shutdown, all at once, the reviewer measured 10.06 seconds once.
- No test locks that the drop of leftover connections repeats.

## Criteria changes
- The goal's note says pull request 5 was merged: that was the owner's answer; on GitHub it was still open, so this branch is based on it.
- Task scope: closing Valkey in `apps/realtime/src/realtime.module.ts` got a time limit, with a small helper `apps/realtime/src/settle-within.ts` and a freeze switch in the test proxy; needed for R2. user: "Приймаю" (2026-12-26)

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · the first pass approved the change and named four older problems: two were fixed at once (a half-sent request, clients that left just before), one with the third commit (a Valkey that never answers), one is not about shutdown and was reported to the owner; the second rejected it (over 10 seconds after a longer Valkey outage, requests in progress cut off, a late half-sent request); all fixed, the third approved the code, the last one code and record

## Open items and blockers
None.
