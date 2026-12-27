# Task: early-voice-stop

Status: done
Template: full
Lane: bug
Modules: none
Design: none
Ticket: none
Base: origin/main at b673e49

## Goal
Pressing Stop always ends a voice recording, also when the recorder has not started yet.
> "Злито, виправ"

(The answer to: fix the early stop of a voice recording, where the microphone keeps recording and Send stays disabled?)

## Scope
- In: `libs/features/chat/src/ui/VoiceRecorder.tsx` and its tests in `libs/features/chat/src/ui/media-ui.test.tsx`.
- Out: the recorders of each platform; how the recorder bar looks; a recorder that returns no file.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | Stop before the recorder has started ends the recording | Given a recorder still starting (the browser asks for the microphone), when the user presses Stop, then the bar closes, and a recorder that starts later is cancelled at once | D1 |
| R2 | Nothing starts the microphone again after Stop | Given a recording, when the chat screen draws again (a new message, typing), then the recording goes on; after Stop it is not started again | D1 |
| R3 | The rest works as before | Given the other chat tests, lint, types and CI, when they run, then they pass | D2, D3 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | Record, stop, send hands over the recorded file (flow) | `libs/features/chat/src/ui/VoiceRecorder.tsx` | same file | preserved | D1 |
| I2 | Cancel stops the recorder and closes the bar (flow) | `libs/features/chat/src/ui/VoiceRecorder.tsx` | same file | preserved | D1 |
| I3 | A second press on Stop does not lose the recording (state) | `libs/features/chat/src/ui/VoiceRecorder.tsx` | same file | preserved | D1 |
| I4 | A recorder that cannot start closes the bar once (error) | `libs/features/chat/src/ui/VoiceRecorder.tsx` | same file | preserved | D1 |
| I5 | Leaving the screen cancels the recorder, also one still starting (state) | `libs/features/chat/src/ui/VoiceRecorder.tsx` | same file | preserved | D1 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | The recorder tests, with the early stop and the redraw, pass | `cd libs/features/chat && pnpm exec jest src/ui/media-ui.test.tsx` | exit 0 | E2 |
| D2 | All chat tests, lint and types pass | `pnpm nx run-many -t test lint typecheck -p features-chat --skip-nx-cache` | exit 0 | E3 |
| D3 | All CI jobs on the pull request pass | `gh pr checks fix/early-voice-stop -R ylevytskyy/wisetalk-app` | exit 0 | E6 |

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
| E1 | `cd libs/features/chat && pnpm exec jest src/ui/media-ui.test.tsx` | EXEC | RED | `evidence/red.log` | old recorder with the new tests: the early Stop does not close the bar; a redraw starts the recorder a second time |
| E2 | `cd libs/features/chat && pnpm exec jest src/ui/media-ui.test.tsx` | EXEC | VERIFIED | `evidence/d1.log` | 13 tests passed; without the guard against a second Stop, or without the cancel on leaving, one test fails |
| E3 | `pnpm nx run-many -t test lint typecheck -p features-chat --skip-nx-cache` | EXEC | VERIFIED | `evidence/d2.log` | tests and lint; the project has no typecheck target, so types are E4 |
| E4 | `cd libs/features/chat && pnpm exec tsc --noEmit -p tsconfig.lib.json` | EXEC | VERIFIED | `evidence/types.log` | no type errors in the library code; the changed test file has none either |
| E5 | `security-check.sh --base origin/main` | EXEC | PASS | none | secrets PASS, permissions PASS, dependencies and network SKIP (nothing changed there); by hand: environments and secrets PASS, access and data isolation SKIP (none touched) |
| E6 | `gh pr checks fix/early-voice-stop -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d3.log` | all 8 jobs passed on `5d2bc4d`; only this file changed after it |

## Criteria changes
None.

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · the first pass found two tests that could not fail; both were strengthened, then approved

## Handoff note
Not from a ticket.

## Open items and blockers
None.
