# Task: voice-note-test

Status: done
Template: full
Lane: bug
Modules: none
Design: none
Ticket: none
Base: origin/main at 6775ce4

## Goal
The test that records and sends a voice note passes every time, also on a slow machine.
> "Злито, виправ"

- Goal: "Злито, виправ" (fix the unstable voice note test); in: `libs/features/chat/src/ui/media-ui.test.tsx`; out: the voice recorder itself and the act(...) warnings of other tests; changes: the test presses Send at once → it waits until Send is enabled, and the recorder in the test takes a moment to stop, as a real one does; keeps: what the test asserts, all other tests; design: none

(The answer to: fix the unstable voice note test in its own small pull request?)

## Scope
- In: `libs/features/chat/src/ui/media-ui.test.tsx`, the first `VoiceRecorder` test.
- Out: the voice recorder itself; the act(...) warnings of other tests.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | The test does not depend on timing | Given a recorder that needs a moment to stop, when the test presses Send, then Send is enabled already and the voice note is sent | D1 |
| R2 | Nothing else changes | Given the other chat tests, lint and all CI jobs, when they run, then they pass | D2, D3 |

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | The test asserts that the recorded file is sent and the recording is not cancelled (state) | `libs/features/chat/src/ui/media-ui.test.tsx` | same test | preserved | D1 |

## Done criteria
- D1: the voice note is sent although stopping takes a moment · check: `cd libs/features/chat && pnpm exec jest src/ui/media-ui.test.tsx` · bar: exit 0 · evidence: E2
- D2: the other chat tests and lint pass · check: `pnpm nx run-many -t test lint -p features-chat --skip-nx-cache` · bar: exit 0 · evidence: E3
- D3: all CI jobs on the pull request pass · check: `gh pr checks fix/voice-note-test -R ylevytskyy/wisetalk-app` · bar: exit 0 · evidence: E5

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written
- [x] Every done criterion has a command and a bar
- [x] `scripts/check-task.sh` run once on this open file: criteria locked (first as a short task; moved here because the fix is in the test itself)

### Build
- [x] Red seen for the right reason: the same failure as in CI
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
| E1 | `cd libs/features/chat && pnpm exec jest src/ui/media-ui.test.tsx` | EXEC | RED | `evidence/red.log` | old test with a recorder that takes 20 ms to stop: Send is pressed while disabled, 0 calls, as in CI |
| E2 | `cd libs/features/chat && pnpm exec jest src/ui/media-ui.test.tsx` | EXEC | VERIFIED | `evidence/d1.log` | the fixed test; 10 more runs passed as well |
| E3 | `pnpm nx run-many -t test lint -p features-chat --skip-nx-cache` | EXEC | VERIFIED | `evidence/d2.log` | the fixed test |
| E4 | `security-check.sh --base origin/main` | EXEC | PASS | none | secrets PASS, permissions PASS, dependencies and network SKIP (nothing changed there); by hand: environments and secrets PASS, access and data isolation SKIP, as only a test changed |
| E5 | `gh pr checks fix/voice-note-test -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d3.log` | all 8 jobs passed on `4400bd4`; only this file changed after it |

## Criteria changes
None.

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · approved; 8 deliberate breakages of the recorder all failed the fixed test

## Handoff note
Not from a ticket.

## Open items and blockers
None.
