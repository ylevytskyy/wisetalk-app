# Task: incoming-call-push

Status: done
Template: full
Lane: bug
Modules: backend, mobile
Design: none
Ticket: none
Base: origin/main at 6775ce4

## Goal
A push about a call has the form the phone's call library reads, the app registers for it and handles answer, decline and cancel, and the caller never waits for the push to be delivered.
> "Так, роби"

(The answer to: build the push code for calls, all five points, checked against the library's real code? It is not called ready for users until it is tried on phones.)

## Scope
- In: `apps/svc-notifications` (form of the call pushes, who gets a cancel); `apps/svc-calls` (sending pushes without waiting); `libs/client/calls` (bridge to the system call screen, call engine, LiveKit audio setup); `apps/mobile` (push token registration, wiring, background cancel task, tests and test config); notes in ADR 0012.
- Out: trying it on phones (needs Apple and Firebase keys and devices); the caller's name on the system call screen of a closed app (ADR 0012 keeps it generic); showing outgoing calls in the system call screen; new device permissions.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | The app registers the device's push token | Given a signed-in phone, when the app starts or the token changes, then the token is sent to the server for this device; on the web nothing is sent | D1 |
| R2 | The push has the form the library reads | Given an incoming call, when the push is sent through Apple or Google, then it has the envelope and the fields the library requires and no caller name or phone number | D2 |
| R3 | The bridge uses the events the library has, and the app uses the bridge | Given the library's own JavaScript, when the user answers or declines on the system call screen, then the engine accepts or declines that call; when the call ends elsewhere, the system screen closes | D1, D3 |
| R4 | A cancelled call does not show "Invalid Call" on an iPhone | Given a cancelled call, when the server sends the cancel, then no call push goes to Apple; Android gets a data message its background task understands | D1, D2 |
| R5 | The caller does not wait for the push | Given a push service that does not answer, when a call is started or ended, then the caller gets the answer at once | D2 |
| R6 | Nothing else changes | Given the existing tests, the native bundles and all CI jobs, when they run, then they pass | D1, D2, D3, D4, D5, D6 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | A call over the open connection rings in the app, can be accepted, declined and ended (state) | `libs/client/calls/src/call-engine.ts` | same file | preserved | D1, D5 |
| I2 | A captured push keeps its flat form for local checks (output) | `apps/svc-notifications/src/providers/capture.provider.ts` | unchanged | preserved | D2, D5 |
| I3 | A push holds no names, phone numbers or message text (output) | `apps/svc-notifications/src/payload.ts` | same file | preserved | D2 |
| I4 | A token refused by Apple or Google is removed (side effect) | `apps/svc-notifications/src/notifications.service.ts` | same file | preserved | D2 |
| I6 | An iPhone starts its call audio when a call connects (side effect) | `libs/client/calls/src/livekit-adapter.native.ts` | same file, per call; left to the system for calls its screen shows | preserved | D1; sound needs a phone |
| I7 | The old bridge and its tests with a made-up library (state) | `libs/client/calls/src/voip-bridge.native.ts` | `libs/client/calls/src/voip-bridge.ts` | removed | D1; point 3 of the approved request — user: "Так, роби" (2026-12-26) |
| I5 | A failed push does not fail the call (error) | `apps/svc-calls/src/calls.service.ts` | same file | preserved | D2 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | Bridge against the library's own JavaScript, engine, token registration, cancel task, and the existing app tests | `pnpm nx run-many -t test -p client-calls client-api mobile --skip-nx-cache` | exit 0 | E5 |
| D2 | Push form, cancel targets, and a caller who is answered while the push service hangs | `pnpm nx run-many -t test -p svc-notifications svc-calls --skip-nx-cache` | exit 0 | E6 |
| D3 | The iOS and Android bundles build and hold the call library | `cd apps/mobile && pnpm exec expo export --platform ios --platform android --no-bytecode --output-dir /tmp/wt-native-new && grep -lq ExpoCallKitTelecom /tmp/wt-native-new/_expo/static/js/ios/*.js && grep -lq ExpoCallKitTelecom /tmp/wt-native-new/_expo/static/js/android/*.js` | exit 0 | E7 |
| D4 | Lint passes everywhere, types pass where they passed before | `pnpm nx run-many -t lint -p client-calls svc-notifications svc-calls mobile --skip-nx-cache && pnpm nx run-many -t typecheck -p svc-notifications svc-calls --skip-nx-cache && pnpm nx run client-calls:build --skip-nx-cache` | exit 0 | E8 |
| D5 | Calls in a browser against the real services still work | `pnpm nx run mobile:calls-e2e --skip-nx-cache` | exit 0 | E9 |
| D6 | All CI jobs on the pull request pass | `gh pr checks fix/incoming-call-push -R ylevytskyy/wisetalk-app` | exit 0 | E12 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written, or "Not applicable" with a reason
- [x] Every done criterion has a command and a bar
- [x] Module items added below: the call library is mocked only at its native module, never its JavaScript; phones are not run
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Build
- [x] Red seen on the unfixed code for the right reason
- [x] Green on the same commands (E2 used a temporary test, now covered by D1)

### Verify
- [x] Security report lines recorded
- [x] Every criterion row points at an evidence row that ran its command
- [x] Refute pass walked this file row by row

### Close
- [x] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `pnpm nx run-many -t test -p svc-notifications svc-calls --skip-nx-cache` | EXEC | RED | `evidence/red-server.log` | unfixed code: 5 new tests fail (push form, cancel to Apple, caller waits for the push) |
| E2 | `cd apps/mobile && pnpm exec jest --selectProjects app --testPathPattern voip-red` | EXEC | RED | `evidence/red-app.log` | unfixed code: the bridge calls functions the library does not have and nothing in the app starts it; the temporary test was removed |
| E3 | `pnpm nx run client-calls:test --skip-nx-cache` | EXEC | RED | `evidence/red-engine.log` | 961dd6a: after a hang-up or a mute while connecting the microphone starts |
| E4 | `pnpm nx run client-calls:test --skip-nx-cache; cd apps/mobile && pnpm exec jest --selectProjects app --testPathPattern system-calls` | EXEC | RED | `evidence/red-review2.log` | 9ebd83f: a late reply of an ended call changes the next one; a hang-up inside connecting starts the microphone; an early mute is lost |
| E11 | `pnpm nx run client-calls:test --skip-nx-cache` | EXEC | RED | `evidence/red-review3.log` | 6086664: a failed call ends without a reason when the server reports the end first |
| E5 | `pnpm nx run-many -t test -p client-calls client-api mobile --skip-nx-cache` | EXEC | VERIFIED | `evidence/d1.log` | 72c577b |
| E6 | `pnpm nx run-many -t test -p svc-notifications svc-calls --skip-nx-cache` | EXEC | VERIFIED | `evidence/d2.log` | 72c577b |
| E7 | `cd apps/mobile && pnpm exec expo export --platform ios --platform android --no-bytecode --output-dir /tmp/wt-native-new && grep -lq ExpoCallKitTelecom /tmp/wt-native-new/_expo/static/js/ios/*.js && grep -lq ExpoCallKitTelecom /tmp/wt-native-new/_expo/static/js/android/*.js` | EXEC | VERIFIED | `evidence/d3.log` | 72c577b |
| E8 | `pnpm nx run-many -t lint -p client-calls svc-notifications svc-calls mobile --skip-nx-cache && pnpm nx run-many -t typecheck -p svc-notifications svc-calls --skip-nx-cache && pnpm nx run client-calls:build --skip-nx-cache` | EXEC | VERIFIED | `evidence/d4.log` | 72c577b |
| E9 | `pnpm nx run mobile:calls-e2e --skip-nx-cache` | EXEC | VERIFIED | `evidence/d5.log` | 72c577b |
| E12 | `gh pr checks fix/incoming-call-push -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d6.log` | the pull request at b426faa |
| E10 | `security-check.sh --base origin/main` | EXEC | PASS | none | secrets PASS, dependencies SKIP (none changed), network SKIP (no approved layer named; by hand: requests go through client-api), permissions PASS; by hand: no new environment keys, no server access rule changed, pushes carry no names or numbers |

## Known limits
- Nothing was tried on a phone: push delivery, the order in which iOS starts the call audio, and the sound of calls the system screen does not show (outgoing ones) need a device and keys.
- An iPhone that is locked when the push starts the closed app probably cannot read the saved sign-in: the system screen rings, but answering fails until the phone is unlocked, and a call the caller cancelled keeps ringing until it times out. Changing how the sign-in is stored is a security decision of its own.
- A decline pressed while the app's JavaScript does not run yet does not reach the server: the caller hears ringing until the call times out.
- A closed app shows "WiseTalk Call", not the caller's name (ADR 0012).
- A group too large for call pushes sends a plain notification instead, and iPhones do not register for those yet.
- That the web sends no push token was read in the code, not tested.
- The type check of `mobile` fails on `main` with the same 32 errors.

## Criteria changes
- Task scope: R3 does not hold for an iPhone that is locked when a push starts the closed app, nor for a decline pressed before the app's JavaScript runs (Known limits 2 and 3) — user: "Приймаю" (2026-12-27)
- Task scope: Android asks for the microphone and notification permissions, both declared before, right after sign-in — user: "Приймаю" (2026-12-27). Corrected after that: the microphone used to be asked at the first call, only the notification permission was never asked

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · an independent reviewer rejected three versions (a hang-up while connecting left the microphone on; late replies changed the next call; failed calls gave no reason), all fixed, and approved 72c577b

## Handoff note
Not from a ticket.

## Open items and blockers
- [x] O1 all CI jobs passed on the pull request at b426faa
- [x] O2 the owner accepted both lines under Criteria changes on 2026-12-27
