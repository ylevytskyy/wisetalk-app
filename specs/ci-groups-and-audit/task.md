# Task: ci-groups-and-audit

Status: done
Template: full
Lane: bug
Modules: config
Design: none
Ticket: none
Base: origin/main at 80e18cc

## Goal
Make the two failing CI jobs, `web-e2e` and `dependency-audit`, pass.
> "Так, виправ"

## Scope
- In: `apps/mobile/e2e/groups.spec.ts`; `refreshGroup` in `libs/features/groups/src/engine.ts` and its test (added once the first failure was out of the way, see Root causes); `overrides` in `pnpm-workspace.yaml` and the lockfile.
- Out: any other application code, the server, the audit ignore list, the workflow.

## Requirements
| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | Fix the group test failure | Given Alice saved a profile name, when she writes to the group, then Bob and Charlie see that name above the message and the whole test passes | D1, D6 |
| R2 | Fix the dependency audit failure | Given the locked dependencies, when the audit runs, then it reports no unignored high or critical advisory and nothing else breaks | D2, D3, D4, D5 |

## Root causes
1. The test expected the sender's account id above a group message. Since profile names landed the app shows the profile name, or "Unknown contact" (`specs/profile-names/spec.md`), so the assertion was out of date. Alice now saves a name and the test expects that name; the name also joined the plaintext sweep.
2. With that fixed, the test failed twice in a row later on: after Alice left the group, Bob kept seeing "3 members". `svc-groups` delivers the leave Commit first and records the new member list afterwards. Bob's refresh, triggered by that Commit, read the old list (the trace shows the old epoch in the reply) and nothing refreshed it again. `refreshGroup` now asks again, at most four times over 1.5 s, while the server's epoch is behind the epoch of a Commit this device already processed.
3. The audit fails on domutils (only through css-select 5, from react-native-svg) and es-toolkit (Storybook). The patched domutils 4 dropped APIs css-select 5 needs, so css-select moves to 7, which is built for it.

## Existing behavior inventory
| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | The group test checks that an incoming message names its sender, for Bob and Charlie (output) | `apps/mobile/e2e/groups.spec.ts:290,301` | same assertions, on the profile name | preserved | D1, E1 |
| I2 | css-select, used by react-native-svg, selects nodes (output) | `pnpm-lock.yaml` domutils 3.2.2 | patched domutils | preserved | D3, E3 |
| I3 | `refreshGroup` stores the server's group, and marks the group removed on 403 (state) | `libs/features/groups/src/engine.ts:853` | same function | preserved | D7, E7 |

## Done criteria
| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | The browser group test passes end to end; Bob and Charlie see the profile name Alice saved above her message | `pnpm nx run mobile:groups-e2e --skip-nx-cache` | exit 0 | E1 |
| D2 | A frozen install works and the production audit has no unignored high or critical advisory | `pnpm install --frozen-lockfile && pnpm audit --prod --audit-level=high` | exit 0 | E2 |
| D3 | css-select, the only user of domutils, still selects nodes with the patched version | `cd libs/ui/components && node -e 'const p=require.resolve("react-native-svg/package.json");const q=require("module").createRequire(p);const s=q("css-select");const u=require("module").createRequire(q.resolve("css-select"))("domutils");const b={type:"tag",name:"b",attribs:{class:"x"},children:[],parent:null,prev:null,next:null};const a={type:"tag",name:"a",attribs:{},children:[b],parent:null,prev:null,next:null};b.parent=a;const r=s.selectAll("a > .x",[a]);if(!(r.length===1&&r[0]===b&&typeof u.removeSubsets==="function"))process.exit(1);console.log("css-select finds the node with the patched domutils")'` | exit 0 | E3 |
| D4 | All CI jobs on the pull request pass, the `nx` job with lint, tests and builds among them | `gh pr checks 1 -R ylevytskyy/wisetalk-app` | exit 0 | E4 |
| D5 | Licence gate passes | `pnpm license:check` | exit 0 | E5 |
| D6 | The CI steps after the group test, which the failure had skipped, pass | `pnpm nx run mobile:group-calls-e2e --skip-nx-cache && pnpm nx run mobile:multi-device-e2e --skip-nx-cache && LEAK_SWEEP_SKIP_BUILD=1 tools/scripts/leak-sweep.sh` | exit 0 | E6 |
| D7 | A refresh that reads a group older than the processed Commit asks again, stops after four tries and keeps newer stored data; existing group engine tests pass | `pnpm nx run features-groups:test --skip-nx-cache` | exit 0 | E7 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written, or "Not applicable" with a reason
- [x] Every done criterion has a command and a bar
- [x] Module items added below: none beyond the build items
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Build
- [x] Red seen: CI run 51827553742 failed at `groups.spec.ts:290` (account id expected, "Unknown contact" shown) and in the audit (domutils, es-toolkit)
- [x] Green on the same commands

### Verify
- [x] Security report lines recorded: secrets PASS; dependencies PASS (production audit clean, the changed packages are at patched versions); network SKIP (no direct call added, `refreshGroup` keeps using the groups API client); permissions PASS; environments PASS (no key added); access PASS (no guard touched, the 403 path is unchanged)
- [x] Every criterion row points at an evidence row that ran its command
- [x] Refute pass walked this file row by row

### Close
- [x] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `pnpm nx run mobile:groups-e2e --skip-nx-cache` | EXEC | VERIFIED | `evidence/d1.log` | b7d6803 |
| E2 | `pnpm install --frozen-lockfile && pnpm audit --prod --audit-level=high` | EXEC | VERIFIED | `evidence/d2.log` | b7d6803 |
| E3 | `cd libs/ui/components && node -e 'const p=require.resolve("react-native-svg/package.json");const q=require("module").createRequire(p);const s=q("css-select");const u=require("module").createRequire(q.resolve("css-select"))("domutils");const b={type:"tag",name:"b",attribs:{class:"x"},children:[],parent:null,prev:null,next:null};const a={type:"tag",name:"a",attribs:{},children:[b],parent:null,prev:null,next:null};b.parent=a;const r=s.selectAll("a > .x",[a]);if(!(r.length===1&&r[0]===b&&typeof u.removeSubsets==="function"))process.exit(1);console.log("css-select finds the node with the patched domutils")'` | EXEC | VERIFIED | `evidence/d3.log` | b7d6803 |
| E4 | `gh pr checks 1 -R ylevytskyy/wisetalk-app` | EXEC | VERIFIED | `evidence/d4.log` | b7d6803 |
| E5 | `pnpm license:check` | EXEC | VERIFIED | `evidence/d5.log` | b7d6803 |
| E6 | `pnpm nx run mobile:group-calls-e2e --skip-nx-cache && pnpm nx run mobile:multi-device-e2e --skip-nx-cache && LEAK_SWEEP_SKIP_BUILD=1 tools/scripts/leak-sweep.sh` | EXEC | VERIFIED | `evidence/d6.log` | b7d6803 |
| E7 | `pnpm nx run features-groups:test --skip-nx-cache` | EXEC | VERIFIED | `evidence/d7.log` | b7d6803 |

## Criteria changes
- D7 and I3 added after the lock: the browser test uncovered the stale member list, and its fix needs its own test. Nothing was weakened.
- Task scope — `refreshGroup` and its test joined the scope, which had excluded application code: the group test cannot pass without that fix. user: "Приймаю" (2026-12-25)
- D4 — checked by the CI jobs of the pull request instead of a local run. On this overloaded machine four or five suites failed on timeouts and on starting `pnpm` from a test (`spawnSync pnpm ENOEXEC`); the same suites pass in CI. user: "Приймаю" (2026-12-25)
- D3 — the same check written without the `|` character, which the checker cannot match inside a table. user: "Приймаю" (2026-12-25)

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · first pass approved the code and reopened this record: the wider scope needed the owner's acceptance, which is now recorded; the second pass walked the finished record

## Open items and blockers
None.
