# Task: incoming-call-push

Status: open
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
| I5 | A failed push does not fail the call (error) | `apps/svc-calls/src/calls.service.ts` | same file | preserved | D2 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | Bridge against the library's own JavaScript, engine, token registration, cancel task, and the existing app tests | `pnpm nx run-many -t test -p client-calls client-api mobile --skip-nx-cache` | exit 0 | O1 |
| D2 | Push form, cancel targets, and a caller who is answered while the push service hangs | `pnpm nx run-many -t test -p svc-notifications svc-calls --skip-nx-cache` | exit 0 | O1 |
| D3 | The iOS and Android bundles build and hold the call library | `cd apps/mobile && pnpm exec expo export --platform ios --platform android --no-bytecode --output-dir /tmp/wt-native-new && grep -lq ExpoCallKitTelecom /tmp/wt-native-new/_expo/static/js/ios/*.js && grep -lq ExpoCallKitTelecom /tmp/wt-native-new/_expo/static/js/android/*.js` | exit 0 | O1 |
| D4 | Lint passes everywhere, types pass where they passed before | `pnpm nx run-many -t lint -p client-calls svc-notifications svc-calls mobile --skip-nx-cache && pnpm nx run-many -t typecheck -p svc-notifications svc-calls --skip-nx-cache && pnpm nx run client-calls:build --skip-nx-cache` | exit 0 | O1 |
| D5 | Calls in a browser against the real services still work | `pnpm nx run mobile:calls-e2e --skip-nx-cache` | exit 0 | O1 |
| D6 | All CI jobs on the pull request pass | `gh pr checks fix/incoming-call-push -R ylevytskyy/wisetalk-app` | exit 0 | O1 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written, or "Not applicable" with a reason
- [x] Every done criterion has a command and a bar
- [x] Module items added below: the call library is mocked only at its native module, never its JavaScript; phones are not run
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Build
- [ ] Red seen on the unfixed code for the right reason
- [ ] Green on the same commands

### Verify
- [ ] Security report lines recorded
- [ ] Every criterion row points at an evidence row that ran its command
- [ ] Refute pass walked this file row by row

### Close
- [ ] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|

## Criteria changes
None.

## Refute pass
Refute pass: pending

## Handoff note
Not from a ticket.

## Open items and blockers
- [ ] O1 not built yet — needs: the build, from the author
