---
status: ratified
type: build
blocked-by: [none]
size: "13–19.5 d (all 9 slices counted; no stretch slices; R1–R3 default to their recommendation, and R2's 0.5 d is counted inside S7)"
---

# M2 — Design system

## Goal

M2 delivers the WiseTalk design system, built on Unistyles 3 and typed Design Tokens (ADR 0007, `docs/adr/0007-unistyles-design-tokens.md:3`):
- `libs/ui/tokens` and `libs/ui/theme`: color (light/dark, semantic aliases), spacing, typography, radius, elevation, motion (`specs/foundation/spec.md:81`).
- `libs/ui/primitives`: Box, Stack, Text, Icon, Pressable, Input, Avatar, Badge, Divider, Sheet (`spec.md:82`).
- `libs/ui/components`: MessageBubble, MessageList row, Composer, ConversationListItem, CallControls, ParticipantTile, IncomingCallScreen, ReceiptTicks, TypingIndicator (`spec.md:83`).
- `apps/ui-kit`: the Storybook host (`spec.md:41`).
- A lint rule that rejects raw literals in `primitives` and `components` (`spec.md:81`, ADR 0007).
- Every `ui/components` item has a story and a passing visual snapshot in light and dark (DoD 6, `spec.md:95`), and `nx affected -t lint test build` stays green with zero boundary violations (DoD 5, `spec.md:94`).

M2 unblocks M3 onward: every feature slice depends on `libs/ui/*` (`spec.md:77`). Skills per slice: `verified-implement` → `tdd-deep` for behaviour; `security-review` for S7 (new dependencies, CI); `verifying-layout-against-design` is not used, because there is no design reference (no Figma, `spec.md:21`).

Owner decisions on 2026-10-05:
- Visual snapshots: Storybook on react-native-web plus Playwright screenshots, light and dark, baselines generated in a Linux container.
- Look: neutral, easily replaced defaults (neutral palette, system font, licensed icon set). A brand change is a token edit only.
- Base branch: `origin/main`, which already carries M1 and the S7 CI (`660920b`). Integration branch `m2/design-system` was created from it.

Out of scope for M2: feature slices and screens (M3+), brand identity, native iOS/Android builds in CI, device or simulator pixel snapshots, i18n and RTL, accessibility audit beyond roles and labels on primitives.

## Context digest

- Repo state, checked 2026-10-05 on `origin/main`: no `libs/ui`, no `apps/ui-kit`, no `metro.config.js` or `babel.config.js` in `apps/mobile` (`ls apps/mobile`), no `plugins` key in `nx.json` (`grep -n plugins nx.json`, empty), no `ui` in `eslint.config.mjs`.
- Boundary rules already allow the layout: `type:ui` may depend only on `type:ui` and `type:util`; `type:app` may depend on `type:ui`; `scope:client` on `scope:client|shared` (`eslint.config.mjs:13-30`). The ui libs take tags `type:ui,scope:client`; `apps/ui-kit` takes `type:app,scope:client` (INFER from the rules and `apps/mobile/project.json:6`).
- Tag completeness is enforced: `tools/lint-boundaries/src/boundaries.spec.ts:40-49` fails any project missing a `type:` or `scope:` tag (Explore report, not re-read).
- `apps/mobile`: Nx targets `lint`, `test`, `typecheck`, `build` (`expo export --platform web`), `start` on port 8107, `prebuild`, `prebuild-check` (`apps/mobile/project.json:7-17`); Jest has two projects, `app` on `jest-expo` and `plugins` in Node (`apps/mobile/jest.config.js:3-16`, Explore report); `@testing-library/react-native` 13.3.3 because 14.x needs a new `test-renderer` (`docs/versions.md:44`).
- Pinned stack: expo 57.0.26, react-native 0.86.3, react 19.2.3, reanimated 4.5.1, worklets 0.10.1, react-native-web ~0.21.0 (`docs/versions.md:9,34-46`).
- Path aliases are `@wisetalk/<scope>-<name>` in `tsconfig.base.json:12-22`; Metro does not read them, so `apps/mobile` and `apps/ui-kit` need a Metro resolver config.
- Latest npm versions and licenses (`npm view`, 2026-10-05):
  - react-native-unistyles 3.4.0 (MIT; peers react-native >=0.81, reanimated, react-native-edge-to-edge, react-native-nitro-modules, @react-native/normalize-colors)
  - react-native-nitro-modules 0.37.1 (MIT)
  - storybook 10.6.1, @storybook/react-native-web-vite 10.6.1, @storybook/react-native 10.6.0 (MIT)
  - @playwright/test 1.63.0 (Apache-2.0)
  - lucide-react-native 1.52.0 (ISC), react-native-svg 15.15.5 (MIT), @expo/vector-icons 15.1.1 (MIT)
- Snapshot tooling: none in the repo. Playwright on web was proven only on M0 spike apps; Maestro and `simctl` exist locally but are native-only and not used by M2 (Explore report on `verifying-mobile-ui`).
- Inherited open issues: `dependency audit REVIEW`, 22 vulns all via `apps/mobile`, no baseline (`specs/m1-skeleton/plan.md` ledger S4c/S5); CC0-1.0 allowlist decision still open; lightningcss MPL-2.0 shipping unverified (`m1-skeleton/plan.md:74`).
- Failure modes to guard, from M0/M1: vacuous passes (S1 `license:check` scanned 0 packages), env-flag false greens (S2 `SMOKE_ONLY`), scripts that clean or write state they did not create (S5), lockfile re-resolution, plugins registered but inert (AC-14), render tests that render nothing (AC-13).
- Nx project names (set by `project.json` `name`, as `client-store` and `tools-lint-boundaries` do): `ui-tokens`, `ui-theme`, `ui-primitives`, `ui-components`, `ui-kit`, `tools-ui-lint`. Every target is hand-written because `nx.json` has no plugins (`grep -n plugins nx.json`, empty).
- Dependency map: S1 → {S2, S3}; S3 → S4; {S1, S2, S4} → {S5a, S5b}; {S5a, S5b} → {S6a, S6b}; all → S7.
- Dispatch waves (topological levels): W1 S1 · W2 S2, S3 · W3 S4 · W4 S5a, S5b · W5 S6a, S6b · W6 S7.
- Harvestable: `apps/mobile/project.json:7-17` (copy for `apps/ui-kit` targets); `libs/client/store/project.json:1-12` (lib template; swap vitest for jest-expo); `.github/workflows/ci.yml` on `origin/main` (the `nx` job runs `affected -t lint test build`, so a `test` target on ui-kit joins CI for free; Explore report cites `:24-57`).
- Not harvestable: `tools/plugin/generators.json:5-11` has only a `service` generator, no RN lib generator (four hand-written `project.json` files are cheaper); no Unistyles or Storybook anywhere in the workspace (Explore grep); another Expo project there uses gluestack/NativeWind, which ADR 0007 rejects.
- ASSUMED (unverified — re-verify at claim time):
  - Unistyles 3.4.0 runs under Expo 57 / RN 0.86.3 with its Babel plugin in this Nx monorepo; the npm peer range (`>=0.81`) is the only evidence. S1 settles it.
  - `@storybook/react-native-web-vite` 10.6.1 resolves `@wisetalk/ui-*` aliases and Unistyles' web runtime without a custom shim. S3 settles it.
  - Playwright screenshots from a Linux container are byte-stable between local Docker and GitHub's `ubuntu` runner. S4 settles it; fallback is a pixel-ratio threshold with the value recorded in the AC.
  - Unistyles 3 needs a native dev build (nitro modules, New Architecture); M2 never runs it natively, so native behaviour is unproven (see R2).
  - Fonts: system font only, so no font loading affects snapshots.

## Open rulings needed

- **R1 — Icon set.** Blocks: S5a only (and only if the owner wants another set). Recommendation: `lucide-react-native` (ISC) over `react-native-svg`, because SVG icons render the same on web and avoid font loading in snapshots; `@expo/vector-icons` (MIT, font-based) is the alternative. Default if no answer: lucide. Confidence: 65 — both pass the license allowlist; the choice is taste plus snapshot stability.
- **R2 — Native evidence. RULED 2026-10-05: yes, S7 includes the non-gating simulator screenshots.** Blocks: nothing; shapes S7. M2's gates prove rendering on web only. Recommendation: S7 adds one non-gating iOS-simulator screenshot of the ui-kit per theme, read back and described, so a Unistyles native break shows up before M3. Confidence: 60 — it costs about 0.5 d of the owner's dev-build setup, and DoD 6 is met by web snapshots without it.
- **R3 — CC0-1.0 in the license allowlist.** Blocks: AC-M2-11 only if a new dependency carries it. Recommendation: allow it for production deps only if one appears; do not widen the list in advance. Confidence: 75 — the carry-over from M1 is still open (`m1-skeleton/plan.md` ledger S1).

## Slices

Branches: every slice works in its own worktree `../wisetalk-wt/m2-<slice>` on branch `m2/<slice>` off `m2/design-system`; the orchestrator merges it back after an independent verifier reruns the gate, then adds one ledger line to § Progress ledger. `m2/design-system` merges to `main` through a PR at S7.

Sizes are owner-calendar days including review. Calibration from M1: S1 (workspace init, tags, one fixture test, one script) took the 1–1.5 d estimate; S6 (Expo shell, config plugins) was estimated 1–2 d. Allow roughly 0.2–0.3 d per primitive and 0.3–0.4 d per composed component (test, story, two baselines, review).

1. **Slice S1: tokens, theme, Unistyles runtime.** Blocked by: none; can start immediately.
   Outcome: `libs/ui/tokens` (typed tokens, light/dark, semantic aliases) and `libs/ui/theme` (Unistyles config, theme switch) exist, and the `apps/mobile` root route renders a themed element whose color changes when the theme flips on the web export.
   Gates: AC-M2-1, AC-M2-2. TDD entry seam: the token objects. First red test: a Vitest/Jest test asserts the light and dark token trees have identical key sets and fails when a dark key is missing.
   Size: 1.5–2.5 d. Basis: two libs and one runtime proof; the Metro/Babel monorepo resolution is the biggest unknown (nothing exists, see digest) and is why the upper bound is 2.5.
   Also: pins `react-native-unistyles`, `react-native-nitro-modules` and `@playwright/test` in `docs/versions.md`; adds the `@wisetalk/ui-tokens` and `@wisetalk/ui-theme` aliases to `tsconfig.base.json` (S2 adds the other two when it creates their paths); adds the Unistyles jest setup for `apps/mobile` and the ui libs (ASSUMED: the package ships jest mocks; check at claim time). Tests use the real theme objects, and AC-M2-6 carries a perturbation that proves a token change reaches the assertions.

2. **Slice S2: raw-literal lint rule.** Blocked by: S1.
   Outcome: ESLint rejects raw color, spacing, font-size, radius, line-height or letter-spacing literals in `libs/ui/primitives` and `libs/ui/components`, and rejects direct `react-native` and `react-native-unistyles` imports in `libs/ui/components` (components compose primitives only); token references pass; `libs/ui/tokens` may hold literals. S2 also creates the skeletons of `libs/ui/primitives` and `libs/ui/components` (`project.json`, tsconfig, `index.ts` barrel, one token-using seed file each, tags `type:ui,scope:client`, targets as in S1) and their two aliases. S5a, S5b, S6a and S6b only append to those barrels.
   Gates: AC-M2-3. TDD entry seam: a local ESLint plugin in new project `tools-ui-lint` (`tools/ui-lint`), wired from `eslint.config.mjs`, with a fixture test in the style of `tools/lint-boundaries/src/boundaries.spec.ts`. First red test: a fixture primitive with `backgroundColor: '#fff'` expects an ESLint error.
   Size: 0.75–1.25 d. Basis: one local ESLint plugin with two rules and one fixture test (the M1 S1 boundary fixture test sat inside a 1–1.5 d estimate for more work), plus four lib skeletons.

3. **Slice S3: Storybook host.** Blocked by: S1.
   Outcome: `pnpm nx run ui-kit:build` (`build-storybook`) produces a static Storybook for one placeholder story with a light/dark toggle, and `pnpm nx run ui-kit:export` bundles the Storybook RN entry with Metro.
   Gates: AC-M2-4. TDD entry seam: the Storybook build target. First red test: the build target run on an empty `stories` glob must fail on "no stories", proving the build is not vacuous.
   Size: 1.5–2.5 d. Basis: a new app with Metro and Vite configs, alias wiring and theme decorator; Storybook is new to the workspace (nothing harvestable, see digest).
   Note: on-device Storybook is not run; only the bundle is built (AC-M2-4 says so). Also: a one-line note in `specs/foundation/spec.md:42` and ADR 0007 that the host is Storybook web plus a built RN entry, with the on-device run deferred, because the owner chose web snapshots. Targets on `ui-kit`: `lint`, `test` (unit tests of the coverage script), `build` (runs `build-storybook`), `export`, `snapshot`, `coverage`.

4. **Slice S4: snapshot harness and coverage script.** Blocked by: S3.
   Outcome: `pnpm nx run ui-kit:snapshot` screenshots every story in light and dark inside a Linux container and compares it with committed baselines. `pnpm nx run ui-kit:coverage` fails when an exported component lacks a story or a light or dark baseline.
   Gates: AC-M2-5. TDD entry seam: the coverage script, a pure function over (exports, stories, baseline files). The scope flag reads `apps/ui-kit/coverage.manifest.json`, which maps each component name from `spec.md:82-83` to one of `primitives-layout`, `primitives-interactive`, `chat`, `calls`. The script is proven with fixtures, since no real components exist yet, and the placeholder story uses the primary token so the token-change perturbation bites. First red test: with one exported component and no story, the script exits non-zero and names it.
   Size: 1.5–2 d. Basis: Playwright runner, container wrapper, comparison and an update flow guarded against writing baselines on a normal run (the S5 cleanup lesson).

5. **Slice S5a: layout and text primitives.** Blocked by: S1, S2, S4.
   Outcome: Box, Stack, Text, Icon, Divider, Badge and Avatar exist, consume only tokens, and each has a story and light/dark baselines.
   Gates: AC-M2-6. TDD entry seam: `Text` and `Box` through React Native Testing Library. First red test: `Text` with `variant="body"` renders the body typography token's font size.
   Size: 1.5–2 d. Basis: seven primitives at about 0.2–0.3 d each.

6. **Slice S5b: interactive primitives.** Blocked by: S1, S2, S4.
   Outcome: Pressable, Input and Sheet exist with pressed, disabled, focus and open/close states proven by tests, and each has a story and light/dark baselines.
   Gates: AC-M2-7. TDD entry seam: `Pressable`. First red test: a disabled `Pressable` does not call `onPress` and exposes `accessibilityState.disabled`.
   Size: 1.5–2.5 d. Basis: three primitives with behaviour; Sheet needs gesture-handler and reanimated, which have no test precedent in the repo.

7. **Slice S6a: chat components.** Blocked by: S5a, S5b.
   Outcome: MessageBubble, MessageList row, Composer, ConversationListItem, ReceiptTicks and TypingIndicator render from primitives only, each with a story and light/dark baselines.
   Gates: AC-M2-8. TDD entry seam: `ReceiptTicks`, a pure state-to-glyph mapping. First red test: the `read` state renders two ticks in the accent token and `sent` renders one in the muted token.
   Size: 2–3 d. Basis: six components at about 0.3–0.4 d plus one review round.

8. **Slice S6b: call components.** Blocked by: S5a, S5b.
   Outcome: CallControls, ParticipantTile and IncomingCallScreen render from primitives only, each with a story and light/dark baselines.
   Gates: AC-M2-9. TDD entry seam: `CallControls`. First red test: pressing mute calls `onToggleMute` once and flips `accessibilityState.selected`.
   Size: 1.5–2 d. Basis: three components, with IncomingCallScreen the largest.

9. **Slice S7: CI wiring and milestone close.** Blocked by: S5a, S5b, S6a, S6b.
   Outcome: a PR from `m2/design-system` runs lint, test and build plus the snapshot job in GitHub Actions and goes red on a token change that alters a story; the DoD 6 coverage script passes over all 19 items (10 primitives + 9 components).
   Gates: AC-M2-10, AC-M2-11. TDD entry seam: `.github/workflows/ci.yml`. First red test: a throwaway PR that changes the primary color token fails the snapshot job.
   Size: 1.25–1.75 d. Basis: M1 S7 (one workflow, one red-probe PR) was estimated 0.5–1 d; this adds a container-based job, the new-dependency license and audit pass, and 0.5 d for the R2 simulator screenshots.
   Also: R2 simulator screenshots (non-gating); ledger and board updates.

## Gates

### AC-M2-1 — Tokens are complete, typed and readable
- Kind:       functional
- Where:      local, CI
- Command:    `pnpm nx run-many -t lint test typecheck -p ui-tokens ui-theme`
- Passes iff: exit 0; the light and dark trees have identical key sets; the tree names all six categories from `spec.md:81` (color, spacing, typography, radius, elevation, motion); every semantic alias resolves to a defined value; the `ui-theme` test shows the Unistyles config registers both themes with the token values; every text-on-surface semantic pair in both themes has contrast ratio >= 4.5; the test counts a non-zero number of tokens **(the number is printed in the log)**
- Fails when: a dark-only or light-only key; an alias pointing at a missing key; a test that iterates an empty list (vacuous pass)
- Baseline:   2026-10-05: none, `libs/ui` does not exist
- Perturbation: delete one dark color key → the key-set test and `tsc` both fail; set a text color equal to its surface → the contrast test fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-M2-2 — Theme switch works in the real runtime
- Kind:       functional
- Where:      local; web export of `apps/mobile`
- Command:    `pnpm nx build mobile && pnpm nx run mobile:theme-e2e` (the Playwright script serves `dist/apps/mobile`, reads the computed color of the themed element, switches the theme, and reads it again)
- Passes iff: build exit 0; the two computed colors equal the light and dark token values and differ; the page logs no Unistyles runtime error
- Fails when: Unistyles is installed but its Babel plugin is inactive so styles are static; the element is unthemed
- Baseline:   2026-10-05: `apps/mobile` has no theme and no Unistyles dependency
- Perturbation: remove the Babel plugin from the config → the two colors stop differing and the gate fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-M2-3 — Raw literals fail lint, tokens pass
- Kind:       functional
- Where:      local, CI
- Command:    `pnpm nx run tools-ui-lint:test` (fixture test) and `pnpm nx run-many -t lint -p ui-primitives ui-components`
- Passes iff: fixtures with a hex color, a numeric padding and a font-size literal each produce an error; a components fixture importing `react-native` or `react-native-unistyles` produces an error; a fixture using tokens and primitives produces none; real lint exits 0 with at least one linted file per project **(the file count is printed)**
- Fails when: the rule is scoped to a glob that matches no files; the rule is registered at `warn`
- Baseline:   2026-10-05: no such rule (`eslint.config.mjs` holds only the boundary rule)
- Perturbation: set either rule to `off` → the fixture test goes red
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-M2-4 — Storybook builds and is not empty
- Kind:       functional
- Where:      local, CI
- Command:    `pnpm nx run ui-kit:build` (runs `build-storybook`) and `pnpm nx run ui-kit:export`
- Passes iff: both exit 0; the web build contains `index.html` and a stories index that lists at least one story; the Metro bundle for the Storybook RN entry is written and non-empty; light and dark are both selectable in the web build **(checked in S4's screenshots)**
- Fails when: an empty stories glob builds green; the alias `@wisetalk/ui-*` is unresolved but tree-shaken away
- Baseline:   2026-10-05: no `apps/ui-kit`
- Perturbation: point the stories glob at an empty directory → the build target fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-M2-5 — The snapshot harness can fail, and coverage is enforced
- Kind:       functional
- Where:      Linux container, local and CI
- Command:    `pnpm nx run ui-kit:snapshot` and `pnpm nx run ui-kit:coverage`
- Passes iff: on a clean tree both exit 0 with a compared-image count > 0; light and dark images of the same story differ; a normal run writes no baseline file; changing the primary color token makes `snapshot` exit non-zero and name the story; removing a story makes `coverage` exit non-zero and name the component
- Fails when: baselines are regenerated on every run (always green); the comparison threshold hides a color change; light and dark render the same theme
- Baseline:   2026-10-05: no snapshot tooling in the repo (Explore report)
- Perturbation: change the primary color token → `snapshot` red; delete one story file → `coverage` red
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-M2-6 — Layout and text primitives are done
- Kind:       functional
- Where:      local, CI
- Command:    `pnpm nx run-many -t lint test -p ui-primitives`, `pnpm nx run ui-kit:coverage -- --scope primitives-layout`, `pnpm nx run ui-kit:snapshot`
- Passes iff: all exit 0; the coverage output lists exactly Box, Stack, Text, Icon, Divider, Badge and Avatar, each with a story and light and dark baselines; every test renders its component and asserts a token-derived style value
- Fails when: a test renders `null` and still passes; a primitive hard-codes a literal the lint rule misses
- Baseline:   2026-10-05: no primitives
- Perturbation: replace `Text` with a component returning `null` → its test and baseline both fail; change a typography token value → the snapshot goes red (tests read the same token tree, so a unit assertion cannot fail on a token change; the Text variant tests go red when Text reads the wrong typography key)
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-M2-7 — Interactive primitives behave
- Kind:       functional
- Where:      local, CI
- Command:    `pnpm nx run-many -t lint test -p ui-primitives`, `pnpm nx run ui-kit:coverage -- --scope primitives-interactive`, `pnpm nx run ui-kit:snapshot`
- Passes iff: all exit 0; coverage lists exactly Pressable, Input and Sheet with stories and light and dark baselines; tests prove pressed, disabled, value-change and open/close behaviour with accessibility roles and states set
- Fails when: a disabled control still fires its handler; Sheet tests replace the animation library with a stub so open/close is never exercised (use the reanimated jest setup instead; ASSUMED available, check at claim time)
- Baseline:   2026-10-05: none
- Perturbation: remove the `disabled` guard in `Pressable` → the disabled test fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-M2-8 — Chat components are done
- Kind:       functional
- Where:      local, CI
- Command:    `pnpm nx run-many -t lint test -p ui-components`, `pnpm nx run ui-kit:coverage -- --scope chat`, `pnpm nx run ui-kit:snapshot`
- Passes iff: all exit 0; coverage lists exactly MessageBubble, MessageList row, Composer, ConversationListItem, ReceiptTicks and TypingIndicator with stories and light and dark baselines; the S2 rule finds no direct `react-native` or `react-native-unistyles` import in `libs/ui/components`, and the boundary lint finds no import outside `@wisetalk/ui-*`
- Fails when: a component bypasses primitives with raw `react-native` views and literals; incoming and outgoing bubbles render identically
- Baseline:   2026-10-05: none
- Perturbation: swap the outgoing-bubble token for the incoming one → the snapshot job fails on MessageBubble; add `import { View } from 'react-native'` to a component → lint fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-M2-9 — Call components are done
- Kind:       functional
- Where:      local, CI
- Command:    `pnpm nx run-many -t lint test -p ui-components`, `pnpm nx run ui-kit:coverage -- --scope calls`, `pnpm nx run ui-kit:snapshot`
- Passes iff: all exit 0; coverage lists exactly CallControls, ParticipantTile and IncomingCallScreen with stories and light and dark baselines; control callbacks fire once per press and toggle states are exposed as accessibility state
- Fails when: a toggle changes only its color and not its accessibility state; the incoming-call screen story shows a placeholder only
- Baseline:   2026-10-05: none
- Perturbation: drop the `onToggleMute` call → the CallControls test fails
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-M2-10 — CI runs the design system and can go red
- Kind:       functional
- Where:      GitHub Actions, private repo `ylevytskyy/wisetalk`
- Command:    `gh pr create` for the clean PR, then `gh pr checks --watch`; a throwaway PR that changes the primary color token, then `gh pr checks`
- Passes iff: the clean PR shows green `nx` and snapshot checks listing the ui projects; the throwaway PR shows the snapshot check red naming the changed stories
- Fails when: `nx affected` selects no ui project on a ui change; the snapshot job is not a required part of the workflow; the Linux runner renders differently from the local container so a clean PR is red
- Baseline:   2026-10-05: `origin/main` CI is green on 4 jobs (`gh pr checks 1`)
- Perturbation: the throwaway token-change PR itself
- Grade:      EXEC | CODE | INFER
- Artifact:

### AC-M2-11 — DoD 5 and 6 hold over the whole design system
- Kind:       functional
- Where:      local, fresh clone of `m2/design-system`
- Command:    `pnpm install --frozen-lockfile && pnpm nx run-many -t lint test build --skip-nx-cache`, `pnpm nx run ui-kit:coverage`, `pnpm nx run ui-kit:snapshot`, `pnpm license:check`, and from the workspace root `.workspace/bin/ws-security-check wisetalk --base origin/main`
- Passes iff: every command exits 0; `run-many` lists the four `ui-*` libs and `ui-kit`; coverage reports 19 items (10 primitives, 9 components), each with a story and light and dark baselines; `license:check` scans a non-zero number of production packages; `ws-security-check` exits 0 and its dependencies line lists no vulnerability introduced by the M2 lockfile diff (it checks only what the change adds, `.workspace/bin/ws-security-check:3`); the 22 pre-existing vulns via `apps/mobile` stay REVIEW
- Fails when: `run-many` passes over an empty graph; a new dependency carries a non-allowlisted license; the lockfile re-resolved an unrelated package
- Baseline:   2026-10-05: not yet measured for the ui projects; audit baseline 22 vulns via `apps/mobile` (`m1-skeleton/plan.md` ledger S5)
- Perturbation: delete one component's baseline PNG → `coverage` fails
- Grade:      EXEC | CODE | INFER
- Artifact:

## Handoff briefs

### Brief — Slice S1
Goal: `libs/ui/tokens` and `libs/ui/theme` with Unistyles 3 running in `apps/mobile`'s web export. Gates AC-M2-1 and AC-M2-2 must pass.
Where: worktree `../wisetalk-wt/m2-s1` on branch `m2/s1`; the orchestrator creates both off `m2/design-system` before dispatch.
Context: read `specs/m2-design-system/plan.md` § S1, AC-M2-1 and AC-M2-2 first; they are your requirements.
- Spec and ADR: `specs/foundation/spec.md:79-84`, `docs/adr/0007-unistyles-design-tokens.md:3`. No Figma: tokens are in-house; the look is a neutral palette, system font, nothing brand-specific.
- Tags: the libs take `type:ui,scope:client` (`eslint.config.mjs:13-30`). Add `@wisetalk/ui-tokens` and `@wisetalk/ui-theme` aliases in the `paths` block (`tsconfig.base.json:12-22`). Targets per ui lib: `lint` (`@nx/eslint:lint`), `test` (jest-expo), `typecheck` (`tsc --noEmit` with jsx), `build` (alias of `typecheck`, since libs are consumed as source). Nx project names: `ui-tokens`, `ui-theme`. Put the Playwright theme check in `apps/mobile` as target `theme-e2e` (script `apps/mobile/e2e/theme.spec.ts`; it serves `dist/apps/mobile` itself).
- `apps/mobile` has no `metro.config.js` or `babel.config.js`; create them. Metro must resolve the `@wisetalk/ui-*` aliases and Unistyles 3 needs its Babel plugin. This is the main unknown; if Unistyles 3.4.0 does not run under Expo 57 and RN 0.86.3, stop with `blocked_on_user` and a log of the failure.
- Existing targets: `apps/mobile/project.json:7-17`; Jest setup `apps/mobile/jest.config.js:3-16`; testing library pinned to 13.3.3 (`docs/versions.md:44`).
- Versions checked 2026-10-05 (`npm view`): react-native-unistyles 3.4.0, react-native-nitro-modules 0.37.1, @playwright/test 1.63.0. Re-check, add them to `docs/versions.md`, and check each license before installing.
- Do not touch `infra/`, `apps/svc-*`, `apps/edge`, `.github/` or other branches. Never commit to `main`. No Co-Authored-By trailers.
Skills to load: verified-implement, tdd-deep.
Done means: the AC-M2-1 command exits 0 and both perturbations go red then green; the AC-M2-2 command exits 0 and its perturbation goes red then green; `pnpm nx run-many -t lint test build --skip-nx-cache` is still green; the work is committed on `m2/s1`.
Report: under 300 words to the orchestrator.
- Open with `stopped_because:`, one of `done` / `context_limit` / `blocked_on_user` / `blocked_on_dependency` / `error`.
- Terse: telegraphic findings, no narrative or hedging. Code, commands, errors and paths verbatim.
- Every factual claim carries `path:line` or the command run; otherwise tag it `INFER`.
- Files, not pasted text. Long output goes to a file under `.logs/`; return the path and a summary of at most 5 lines. Verification runs write their raw log there; report command, exit code and log path.
- Close with ONE self-critique block: weaknesses and assumptions only where they could change the verdict (or say none), then `Confidence: 0-100` and one sentence.

## Progress-board snippet
- [x] **[M2 Design system](specs/m2-design-system/plan.md)**: 13–19.5 d. Unistyles 3 tokens and theme, 10 primitives, 9 components, Storybook web + Playwright light/dark snapshots, raw-literal lint, CI; unblocks M3+.

## Progress ledger

- 2026-10-05: plan ratified by owner; R2 = yes (counted in S7). Plan drafted on `m2/design-system` (off `origin/main` 660920b). Owner rulings: web Storybook + Playwright snapshots, neutral defaults, base `origin/main`.
- 2026-10-05: S1 verified on `m2/s1` e4fc4fc. AC-M2-1 (82 tokens per theme) and AC-M2-2 EXEC, perturbations red then green, independent rerun and refute-review clean. Open: native untested; contrast test covers `text*` pairs only (`danger`/`success` as text uncovered, owner declined a test); 22 audit vulns equal the M1 baseline, not diffed.
- 2026-10-05: S2 verified on `m2/s2` 4926190 (AC-M2-3 EXEC: 17 fixture tests, 4 files linted per lib, perturbations red then green, refute-review clean). Open: rule false negatives (TS `as`/`!` wrappers, logical spacing props, template literals, `.js` files); owner deferred them to S5.
- 2026-10-05: S3 verified on `m2/s3` 97b5b30 (AC-M2-4 EXEC: web build 1 story, RN bundle 6.17 MB, token flows light/dark in a browser, empty-glob perturbation red; a stories-index guard was added because Storybook exits 0 on an empty glob). Open: `mdn-data` CC0-1.0 and `vite-plugin-rnw` (MIT*) fail `license-check --start apps/ui-kit` (R3, blocks AC-M2-11); alias lists in `apps/ui-kit` tsconfig and jest are hand-kept; native untested.
- 2026-10-05: S2 and S3 merged into `m2/design-system` (3be2c31, 67920a3); merged-tree rerun of AC-M2-1..4 green, `run-many` fails only the known `server-kafka:test`, `svc-echo:test`.
- 2026-10-05: S4 verified on `m2/s4` 05b6b76 and merged into `m2/design-system` (AC-M2-5 EXEC: snapshot compared 2 images, light and dark differ, one-unit token change red, story-less export red in coverage, no baseline written on a normal run, threshold 0; independent rerun clean). Open: `coverage` checks 0 components until S5 (seeds exempt in manifest, remove when seed files go); baselines proven on macOS Docker only, Linux CI byte-exactness untested; dark canvas does not fill the viewport (S3 code); baseline naming `<group>-<Component>--<story>-<theme>.png` and `<Component>.stories.tsx` bind S5 and S6; code-reviewer pass not run.
- 2026-10-05: S5a and S5b verified and merged into `m2/design-system` (merges 6e2777d, 8eaab5a). AC-M2-6 and AC-M2-7 EXEC by independent verifiers, then a merged-result rerun: lint, test, typecheck on ui-primitives, ui-tokens, ui-theme, ui-components, ui-kit and tools-ui-lint exit 0; `nx affected` over 19 projects exit 0; coverage lists all 10 primitives with story and light/dark; snapshot compared 38 images, none written on a normal run; AC-M2-2 theme e2e and license check green. Code-reviewer findings fixed: Badge success contrast (new `green.700`), Sheet scrim token and drag spring-back, ui-components jest reanimated setup, mutant-killing tests, ui-lint folds constant expressions and sees through TS wrappers, Icon a11y. Open: seed files and their manifest exemptions stay until S6a (`SeedCard` composes `SeedSurface`); Pressable lacks `selected`/`busy`, needed by S6b CallControls; no border-width token (Input, Divider use `hairlineWidth`); Sheet modal semantics are iOS-only with hard-coded English labels; ui-lint does not cover borderRadius, lineHeight, letterSpacing, width, height, borderWidth (owner call); Linux CI byte-exactness and native device runs untested.
- 2026-10-05: S6a and S6b verified and merged into `m2/design-system` (merges 62a47c2 S6b, 937d9d6 S6a). AC-M2-8 and AC-M2-9 EXEC by independent verifiers, delta re-verify after review fixes, then a merged-result rerun at 937d9d6: lint, test, typecheck on the six ui projects exit 0; `nx affected --base=cfcabe8` 3 projects exit 0; coverage lists all 19 components with story and light/dark, `exempt` empty; snapshot compared 90 images, none written; `mobile:theme-e2e` and license check green; seed files and exemptions removed. Review fixes: Pressable `tone` (accent, danger, plain), `selected`, `busy`, `stretch`; Avatar `decorative`; `grow` and `shrink` on Box, Stack, Input; CallControls fixed labels; chat layout (truncation, bubble shrink), long-content stories. Open follow-ups: web export never maps `accessibilityState` to aria (react-native-web 0.21.3, read not run); `danger` has no pressed token; plain+selected is nearly invisible on light; bubble has no true max-width (no percentage token); `MessageListRow` avatar bottom-aligned under long bubbles; `Pressable` `stretch` doc says width, `alignSelf` stretches the cross axis only; static `ConversationListItem` row has no role (web aria-label); TypingIndicator live region may not announce on first mount, and it is static (no reduced-motion handling yet); unused `LONG` constant in two stories and a near-vacuous time-edge test; no `Input` `onSubmitEditing`, hard-coded English defaults, disabled Send contrast; story titles are spaced (`Chat/Message Bubble`) because the coverage regex needs kebab ids; ui-lint scope (borderRadius, lineHeight, letterSpacing, width, height, borderWidth) still an owner call; Linux CI byte-exactness and native device runs untested.
- 2026-10-05: S7 CI merged to `main` (PR #3, merge affb9db, commit 9c54028); AC-M2-10 passed on GitHub: PR #3 checks nx, snapshot, license, gitleaks, integration green (run 37334069089); red probe PR #4 changed `blue.600`, the snapshot job failed naming the changed stories (90 images compared, run 37334206628), PR closed unmerged, branch deleted. AC-M2-11 run locally by the worker in the `m2-s7` worktree, not a literal fresh clone: install, run-many lint/test/build, coverage 19 items, license check (207 prod packages root, 718 `apps/mobile`), snapshot 90 images, `ws-security-check` exit 0 (22 vulns REVIEW equal the baseline; permissions REVIEW for `apps/ui-kit/app.json`; scan ran on the main checkout and does not cover `ci.yml`). The S7 diff merged WITHOUT independent code review. Open: R2 simulator screenshots pending (owner dev build); CC0-1.0 (R3, ruled yes) and `vite-plugin-rnw` `MIT*` still fail `license-check --start apps/ui-kit`, which CI does not scan; M2 board box left unticked until R2 is done or the owner accepts deferral; Linux CI byte-exactness now exercised by the passing snapshot job.
- 2026-10-05: license follow-up on `m2/license-ui-kit`: CC0-1.0 allowed (PR #5); `vite-plugin-rnw@0.0.11` handled by an exact name@version exception in `tools/license-check` (its `package.json` has no license field, the shipped LICENSE file reads MIT); `license:check` now also scans `apps/ui-kit` (866 production packages, OK), so CI covers it. M2 board box stays unticked until R2 is done.
- 2026-10-05: R2 native evidence on `m2/shared-scene` (74f3697, 898d7c8; not merged). ui-kit dev build on the iOS 27 simulator (iPhone 18 Pro) in light and dark, 1206x2622 captures read back by the orchestrator: Avatar story and Calls/Incoming Call Screen/Default switch whole-canvas theme from the new on-device Light/Dark toggle (pressed, no code edit); the choice persists across stories. `withIosScene` moved to `tools/expo-plugins` (`@wisetalk/expo-plugins`) so ui-kit no longer crashes on launch with the iOS 27 UIScene error; mobile prebuild-check, tests, lint, `license:check` exit 0, removing the plugin turns prebuild-check red. Evidence: `.workspace/evidence/ios-uikit-toggle-{light,dark}-{avatar,incoming-call}.png` (untracked). Limits: two stories only (no Message bubble or Call controls); JS-only change run on the older native binary, not a fresh native build; Storybook "set storage in getStorybookUI" warning toast still shows; Maestro `hierarchy` hangs on this sim, point taps used; non-gating per R2. M2 board box ticked.

## Machine-readable
```json
{
  "milestone": "M2",
  "size": "13-19.5 d",
  "slices": [
    {"id": "S1", "title": "Tokens, theme, Unistyles runtime", "blockedBy": [], "gates": ["AC-M2-1", "AC-M2-2"], "size": "1.5-2.5 d", "seam": "token objects"},
    {"id": "S2", "title": "Raw-literal lint rule", "blockedBy": ["S1"], "gates": ["AC-M2-3"], "size": "0.75-1.25 d", "seam": "ESLint config + fixture test"},
    {"id": "S3", "title": "Storybook host", "blockedBy": ["S1"], "gates": ["AC-M2-4"], "size": "1.5-2.5 d", "seam": "build-storybook target"},
    {"id": "S4", "title": "Snapshot harness and coverage script", "blockedBy": ["S3"], "gates": ["AC-M2-5"], "size": "1.5-2 d", "seam": "coverage script"},
    {"id": "S5a", "title": "Layout and text primitives", "blockedBy": ["S1", "S2", "S4"], "gates": ["AC-M2-6"], "size": "1.5-2 d", "seam": "Text and Box via RNTL"},
    {"id": "S5b", "title": "Interactive primitives", "blockedBy": ["S1", "S2", "S4"], "gates": ["AC-M2-7"], "size": "1.5-2.5 d", "seam": "Pressable"},
    {"id": "S6a", "title": "Chat components", "blockedBy": ["S5a", "S5b"], "gates": ["AC-M2-8"], "size": "2-3 d", "seam": "ReceiptTicks"},
    {"id": "S6b", "title": "Call components", "blockedBy": ["S5a", "S5b"], "gates": ["AC-M2-9"], "size": "1.5-2 d", "seam": "CallControls"},
    {"id": "S7", "title": "CI wiring and milestone close", "blockedBy": ["S5a", "S5b", "S6a", "S6b"], "gates": ["AC-M2-10", "AC-M2-11"], "size": "1.25-1.75 d", "seam": ".github/workflows/ci.yml"}
  ],
  "gates": [
    {"id": "AC-M2-1", "kind": "functional", "passesIff": "tokens key sets equal across themes, aliases resolve, contrast >= 4.5, non-zero token count"},
    {"id": "AC-M2-2", "kind": "functional", "passesIff": "web export computed color differs between themes and equals token values"},
    {"id": "AC-M2-3", "kind": "functional", "passesIff": "literal fixtures error, token fixture passes, real lint non-vacuous"},
    {"id": "AC-M2-4", "kind": "functional", "passesIff": "storybook web and RN bundle build non-empty; empty glob fails"},
    {"id": "AC-M2-5", "kind": "functional", "passesIff": "token change turns snapshot red; missing story turns coverage red; no baseline writes on normal run"},
    {"id": "AC-M2-6", "kind": "functional", "passesIff": "7 layout/text primitives each with test, story, light+dark baselines"},
    {"id": "AC-M2-7", "kind": "functional", "passesIff": "Pressable, Input, Sheet behaviour tests plus stories and baselines"},
    {"id": "AC-M2-8", "kind": "functional", "passesIff": "6 chat components each with story and light+dark baselines, primitives only"},
    {"id": "AC-M2-9", "kind": "functional", "passesIff": "3 call components with behaviour tests, stories and baselines"},
    {"id": "AC-M2-10", "kind": "functional", "passesIff": "clean PR green, token-change PR red on snapshot job"},
    {"id": "AC-M2-11", "kind": "functional", "passesIff": "fresh-clone run-many, coverage of 19 items, license and audit pass"}
  ],
  "openRulings": [
    {"id": "R1", "question": "Icon set: lucide-react-native vs @expo/vector-icons", "blocks": ["S5a"], "confidence": 65},
    {"id": "R2", "question": "Add non-gating iOS simulator screenshots at S7", "blocks": [], "confidence": 60},
    {"id": "R3", "question": "CC0-1.0 in license allowlist", "blocks": ["S7"], "confidence": 75}
  ]
}
```
