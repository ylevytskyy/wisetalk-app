# Task: voice-note-test

Status: open
Template: full
Lane: bug
Modules: none
Design: none
Ticket: none
Base: origin/main at 6775ce4

## Goal
The test that records and sends a voice note passes every time, also on a slow machine.
> "Злито, виправ"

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
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | The voice note is sent although stopping takes a moment | `cd libs/features/chat && pnpm exec jest src/ui/media-ui.test.tsx` | exit 0 | E2 |
| D2 | The other chat tests and lint pass | `pnpm nx run-many -t test lint -p features-chat --skip-nx-cache` | exit 0 | E3 |
| D3 | All CI jobs on the pull request pass | `gh pr checks fix/voice-note-test -R ylevytskyy/wisetalk-app` | exit 0 | O1 |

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
- [ ] Refute pass walked this file row by row

### Close
- [ ] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `cd libs/features/chat && pnpm exec jest src/ui/media-ui.test.tsx` | EXEC | RED | `evidence/red.log` | old test with a recorder that takes 20 ms to stop: Send is pressed while disabled, 0 calls, as in CI |
| E2 | `cd libs/features/chat && pnpm exec jest src/ui/media-ui.test.tsx` | EXEC | VERIFIED | `evidence/d1.log` | the fixed test; 10 more runs passed as well |
| E3 | `pnpm nx run-many -t test lint -p features-chat --skip-nx-cache` | EXEC | VERIFIED | `evidence/d2.log` | the fixed test |
| E4 | `security-check.sh --base origin/main` | EXEC | PASS | none | secrets PASS, permissions PASS, dependencies and network SKIP (nothing changed there); by hand: only a test changed |

## Criteria changes
None.

## Refute pass
Refute pass: pending

## Handoff note
Not from a ticket.

## Open items and blockers
- [ ] O1 CI on the pull request — needs: a finished run, from GitHub
