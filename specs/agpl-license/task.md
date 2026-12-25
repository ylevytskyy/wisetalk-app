# Task: agpl-license

Status: done
Template: full
Lane: config
Modules: config
Design: none
Ticket: none
Base: origin/main at 6899ca8, on top of chore/public-source-cleanup at 82c8309

## Goal
License WiseTalk's own source under AGPL-3.0 and ship the MIT text for the OpenMLS code and test vectors copied into the repository.
> "AGPL-3.0"

## Scope
- In: root `LICENSE`; the `license` field of our own package and crate manifests; MIT text beside the vendored OpenMLS code and its test vectors; the Rust license gate accepting our own unpublished crates; ADR 0017 and a pointer in ADR 0001.
- Out: product code, dependencies, a public README, contributor terms, third-party notices inside the apps, the new public repository.

## Requirements

| # | User requirement | Scenario and expected result | Criteria |
|---|---|---|---|
| R1 | "AGPL-3.0" | Given the repository, when its license file and manifests are read, then all name AGPL-3.0 and the text is the official one | D1, D2 |
| R2 | OpenMLS keeps its MIT notice | Given the copied OpenMLS code and vectors, when their folders are read, then each has the upstream license text | D3 |
| R3 | The license gates still work | Given the new license, when both gates run, then they pass and still check third-party packages | D4, D5 |
| R4 | Crates still resolve | Given the changed manifests, when cargo reads them with the lock files, then nothing needs an update | D6 |

## Existing behavior inventory

| # | Behavior (kind) | Old location | New location | Status | Evidence |
|---|---|---|---|---|---|
| I1 | JS license gate passes on allowed packages (output) | `package.json:11` | `package.json:11` | preserved | E4, D4 |
| I2 | Rust license gate checks third-party crates (output) | `libs/client/crypto/core/deny.toml:6` | `libs/client/crypto/core/deny.toml:6` | preserved | E5, D5 |

## Done criteria

| # | Check (what is observed) | Command or observation | Bar | Evidence |
|---|---|---|---|---|
| D1 | Every own manifest names AGPL-3.0-only | `node -e 'const {execFileSync}=require("child_process"),fs=require("fs");const ls=p=>execFileSync("git",["ls-files",p]).toString().trim().split("\n").filter(f=>!f.includes("vendor/")&&!f.includes("license-fixtures/"));const bad=[];let n=0;for(const f of ls("*package.json")){const l=JSON.parse(fs.readFileSync(f)).license;n++;if(l!=="AGPL-3.0-only")bad.push(f+" "+l)}for(const f of ls("*Cargo.toml")){n++;if(!/^license = "AGPL-3.0-only"$/m.test(fs.readFileSync(f,"utf8")))bad.push(f)}console.log(n+" manifests",bad);process.exit(bad.length)'` | exit 0 | E1 |
| D2 | License text equals the SPDX copy, ignoring layout and http or https in links | `diff -B <(tr -s "[:space:]" "\n" < LICENSE) <(sed "s,http://,https://,g" <(tr -s "[:space:]" "\n" < <(curl -fsSL https://raw.githubusercontent.com/spdx/license-list-data/main/text/AGPL-3.0-only.txt)))` | exit 0 | E2 |
| D3 | Both copies equal the upstream OpenMLS license at the vendored commit | `gh api -H "Accept: application/vnd.github.raw" "repos/openmls/openmls/contents/LICENSE?ref=3a3e35de3feeca8f6605143c464d5452ae584d43" > /tmp/openmls-license.txt && cmp /tmp/openmls-license.txt libs/client/crypto/core/vendor/openmls/LICENSE && cmp /tmp/openmls-license.txt libs/client/crypto/core/vectors/LICENSE` | exit 0 | E3 |
| D4 | JS license gate and its tests pass | `pnpm license:check && NX_DAEMON=false pnpm nx run tools-license-check:test --skip-nx-cache` | exit 0 | E4 |
| D5 | Rust license gate passes for both workspaces | `cargo deny --manifest-path libs/client/crypto/core/Cargo.toml check licenses && cargo deny --manifest-path libs/client/crypto/module/rust/Cargo.toml check licenses` | exit 0 | E5 |
| D6 | Cargo manifests resolve with unchanged lock files | `cargo metadata --locked --no-deps --format-version 1 --manifest-path libs/client/crypto/core/Cargo.toml > /dev/null && cargo metadata --locked --no-deps --format-version 1 --manifest-path libs/client/crypto/core/wasm/Cargo.toml > /dev/null && cargo metadata --locked --no-deps --format-version 1 --manifest-path libs/client/crypto/module/rust/Cargo.toml > /dev/null` | exit 0 | E6 |

## Checklists
### Before the first edit
- [x] Goal quotes the request; scope says what is out
- [x] Inventory written, or "Not applicable" with a reason
- [x] Every done criterion has a command and a bar
- [x] Module items added below (`modules/`); no design
- [x] `scripts/check-task.sh` run once on this open file: criteria locked

### Verify
- [x] Security report lines recorded: secrets PASS (license texts and manifest fields only); dependencies SKIP (no version or lock file changed); network, permissions, environments, access and data isolation SKIP (none touched)
- [x] Every criterion row points at an evidence row that ran its command
- [x] Refute pass walked this file row by row (`pipeline/task-file.md`)

### Close
- [x] `scripts/check-task.sh` on this file exits 0

## Evidence log
| # | Command | Grade | Verdict | Log | State |
|---|---|---|---|---|---|
| E1 | `node -e 'const {execFileSync}=require("child_process"),fs=require("fs");const ls=p=>execFileSync("git",["ls-files",p]).toString().trim().split("\n").filter(f=>!f.includes("vendor/")&&!f.includes("license-fixtures/"));const bad=[];let n=0;for(const f of ls("*package.json")){const l=JSON.parse(fs.readFileSync(f)).license;n++;if(l!=="AGPL-3.0-only")bad.push(f+" "+l)}for(const f of ls("*Cargo.toml")){n++;if(!/^license = "AGPL-3.0-only"$/m.test(fs.readFileSync(f,"utf8")))bad.push(f)}console.log(n+" manifests",bad);process.exit(bad.length)'` | EXEC | VERIFIED | `evidence/d1.log` | branch chore/agpl-license |
| E2 | `diff -B <(tr -s "[:space:]" "\n" < LICENSE) <(sed "s,http://,https://,g" <(tr -s "[:space:]" "\n" < <(curl -fsSL https://raw.githubusercontent.com/spdx/license-list-data/main/text/AGPL-3.0-only.txt)))` | EXEC | VERIFIED | `evidence/d2.log` | branch chore/agpl-license |
| E3 | `gh api -H "Accept: application/vnd.github.raw" "repos/openmls/openmls/contents/LICENSE?ref=3a3e35de3feeca8f6605143c464d5452ae584d43" > /tmp/openmls-license.txt && cmp /tmp/openmls-license.txt libs/client/crypto/core/vendor/openmls/LICENSE && cmp /tmp/openmls-license.txt libs/client/crypto/core/vectors/LICENSE` | EXEC | VERIFIED | `evidence/d3.log` | branch chore/agpl-license |
| E4 | `pnpm license:check && NX_DAEMON=false pnpm nx run tools-license-check:test --skip-nx-cache` | EXEC | VERIFIED | `evidence/d4.log` | branch chore/agpl-license |
| E5 | `cargo deny --manifest-path libs/client/crypto/core/Cargo.toml check licenses && cargo deny --manifest-path libs/client/crypto/module/rust/Cargo.toml check licenses` | EXEC | VERIFIED | `evidence/d5.log` | branch chore/agpl-license |
| E6 | `cargo metadata --locked --no-deps --format-version 1 --manifest-path libs/client/crypto/core/Cargo.toml > /dev/null && cargo metadata --locked --no-deps --format-version 1 --manifest-path libs/client/crypto/core/wasm/Cargo.toml > /dev/null && cargo metadata --locked --no-deps --format-version 1 --manifest-path libs/client/crypto/module/rust/Cargo.toml > /dev/null` | EXEC | VERIFIED | `evidence/d6.log` | branch chore/agpl-license |

Logs stay local: receipts record machine paths.

## Criteria changes
- Criterion D1 — the shell expanded the unquoted file pattern, so only 4 manifests were read; the pattern now reaches git and every own manifest is read. Same bar, wider surface. user: "Приймаю" (2026-12-25)
- Criterion D4 — the test command named a folder that is not a pnpm package and could not start; it now runs the same tests through their nx target. Same bar. user: "Приймаю" (2026-12-25)

## Refute pass
Refute pass: by independent · report: `evidence/refute.json` · the first pass broke D1 (a manifest without a license) and I2 (the crate exception was too wide); both were fixed and rerun

## Handoff note
Not a ticket.

## Open items and blockers
None.
