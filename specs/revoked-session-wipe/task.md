# Task: revoked-session-wipe

Status: done
Template: full
Lane: bug
Modules: mobile
Design: none
Ticket: none
Base: origin/main at 66dac65

## Goal
Messages kept on a device disappear when its session was revoked while the app was closed, and nobody ever sees the history of the person who used the app there before.
> "Так, виправ"

(The answer to: fix the local history that stays when a session was revoked while the app was closed?)

## Scope
- In: how `libs/features/auth` reacts to a refused session and starts a new one; the app's wiring of the wipe in `apps/mobile/src/config/auth.ts`; tests for both, the multi-device browser test included; a note in ADR 0015.
- Out: the server and its answer to a refused session (one answer for every reason, decided in ADR 0009); separate databases per account; encryption of the stores; the wipe while the app is open.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | History goes when the session was revoked while the app was closed | Given a linked device with history, or a primary one whose number was registered elsewhere, when it is revoked while closed and opened again, then it shows the sign-in screen and its messages, media and keys are gone | D1, D2 |
| R2 | The next person never sees earlier history | Given history of one account on an install, when another account signs in or is linked there, then the history is gone before the first signed-in screen; if it can not be removed, the sign-in fails | D1, D2 |
| R3 | Nobody loses history for another reason | Given a primary device whose session only ran out, or a server that can not be reached, when the same account signs in again, then its history is still there | D1, D2 |
| R4 | Nothing else changes | Given the existing tests and all CI jobs, when they run, then they pass | D1, D3, D4 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | A refused session reads the final Notices once, then drops the token and the Device; if they can not be asked for, a primary device keeps both for the next start (state) | `refresh` and `readFinalNotices` in `libs/features/auth/src/auth-service.ts` | same file | preserved | D1, D2 |
| I2 | A refusal that arrives after a new sign-in does not touch the new session (state) | `refresh` in `libs/features/auth/src/auth-service.ts` | same file | preserved | D1, D2 |
| I3 | A device revoked while the app is open is wiped and shows the sign-in screen (state) | `handleDeviceRevoked` in `libs/features/devices/src/devices-engine.ts` | unchanged | preserved | D1, D2 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | Every case of R1-R3 and the existing sign-in, app route and device tests | `pnpm nx run-many -t test -p features-auth features-devices mobile --skip-nx-cache` | exit 0 | E3 |
| D2 | In a browser with the real services: unlinked while closed, the store is empty on reopening; a session that ran out keeps it; another number empties it | `pnpm nx run mobile:multi-device-e2e --skip-nx-cache` | exit 0 | E4 |
| D3 | Lint passes everywhere, types pass where they passed before | `pnpm nx run-many -t lint -p features-auth features-devices mobile --skip-nx-cache && pnpm nx run-many -t typecheck -p features-auth --skip-nx-cache` | exit 0 | E5 |
| D4 | All CI jobs on the pull request pass | `gh pr checks fix/revoked-session-wipe -R ylevytskyy/wisetalk-app` | exit 0 | E8 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written, or "Not applicable" with a reason
- [x] Every done criterion has a command and a bar
- [x] Module items added below: checked in a browser against the real services; iOS and Android are not run, their stores are covered by their own tests
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Build
- [x] Red seen on the unfixed code for the right reason
- [x] Green on the same commands

### Verify
- [x] Security report lines recorded
- [x] Every criterion row points at an evidence row that ran its command
- [x] Refute pass walked this file row by row

### Close
- [x] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `cd libs/features/auth && pnpm exec jest --forceExit src/auth-service.test.ts` | EXEC | RED | `evidence/red-tests.log` | unfixed code: 10 new tests fail, 58 pass |
| E2 | `pnpm nx run mobile:multi-device-e2e --skip-nx-cache` | EXEC | RED | `evidence/red-browser.log` | unfixed code: 5 records stay for 15 s after reopening |
| E3 | `pnpm nx run-many -t test -p features-auth features-devices mobile --skip-nx-cache` | EXEC | VERIFIED | `evidence/d1.log` | 10e0a1e |
| E4 | `pnpm nx run mobile:multi-device-e2e --skip-nx-cache` | EXEC | VERIFIED | `evidence/d2.log` | 10e0a1e |
| E5 | `pnpm nx run-many -t lint -p features-auth features-devices mobile --skip-nx-cache && pnpm nx run-many -t typecheck -p features-auth --skip-nx-cache` | EXEC | VERIFIED | `evidence/d3.log` | 10e0a1e |
| E6 | `pnpm nx run mobile:multi-device-e2e --skip-nx-cache` | EXEC | RED | `evidence/red-other-account.log` | wipe before another account switched off: the next person sees the earlier message |
| E7 | `security-check.sh --base origin/main` | EXEC | PASS | none | secrets PASS, dependencies SKIP (none changed), network SKIP (no new calls), permissions PASS; by hand: no new environment keys, no server access rule touched |
| E8 | `gh pr checks fix/revoked-session-wipe -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d4.log` | the pull request at aa48e62 |

## Known limits
- A linked device is wiped on any refused session, not only a revoked one: after 30 days unused, or when a renewed session was lost before it was saved. The server gives one answer for every reason. The history stays on the primary device, and linking again brings the last 30 days.
- If a session ran out on the version before this one, nothing says whose history is there, so it is wiped at the next sign-in, the same account's included.
- A primary device whose number was registered elsewhere keeps its history when it is opened after more than 30 days, or when the answer to its last request was lost; another account signing in still wipes it.
- If the wipe fails while a device is being linked, the link screen keeps waiting; the next start finishes the wipe and signs in, but without the transfer of the last 30 days.
- `mobile` does not pass its type check on `main` either: the same 32 errors with and without this change.
- On a primary device whose session just ran out, the history stays on the device: the same account finds it again, another account signing in wipes it. It is not shown on the sign-in screen.
- A device linked before this change carries no mark that it is linked, so after a refused session it is treated like a primary device: its history stays until another account signs in.
- The sign-in screen appears a moment before the wipe ends. A sign-in started then waits for it, or clears a history that is not its own.
- iOS and Android were not run.

## Criteria changes
- Task scope: D3 no longer asks for the type check of `mobile`, which fails on `main` with the same 32 errors, or of `features-devices`, which has none — user: "Приймаю" (2026-12-26)
- Task scope: a linked device is wiped on any refused session, and a history left by a session that ran out before this version is wiped at the next sign-in (Known limits 1 and 2) — user: "Приймаю" (2026-12-26)

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · the first pass rejected it (a failed wipe during sign-in left web half signed in; rules missing from the limits), the second rejected it (a slow start could sign the new account in before the wipe ended); all fixed, the third approved the code and named three narrow timings, fixed as well; the last approved code and record. It noted that a refusal arriving while the app is open now wipes too; the scope line means the older path for a revocation notice

## Open items and blockers
- [x] O1 the owner accepted both lines under Criteria changes on 2026-12-26
